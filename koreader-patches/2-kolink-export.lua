--[[
KOLink bridge: copies what the Supernote KOLink plugin needs out of KOReader's own folders
(into a folder the plugin is allowed to read), and takes jump requests back from it.

The Supernote firmware only lets plugins read a few folders (/sdcard/Document, /sdcard/Note,
/sdcard/MyStyle, ...). KOReader keeps its reading history in /sdcard/koreader/history.lua and
its highlights in each book's sidecar under docsettings/, both outside that list. So instead of
asking for more room, this patch copies the things the plugin wants into /sdcard/Document/KOLink/:

  history.txt        one line per book:  <unix time>\t<full path>\t<title>
  index.txt          one line per exported book: <full path>\t<export file name>
                     (the plugin looks the export file up here; it never works the name out itself)
  <name>-<hash>.lua   return { book = "...", updated = ..., annotations = {
                                {page=<n>, xp="...", text="...", note="...", chapter="...", when=<t>}, ... } }
                     page is set for PDFs (1-based), xp for EPUBs (xpointer string).

and reads a request file the plugin writes when you tap a link in a note:

  /sdcard/Document/KOLink/goto.lua       return { book = "...", page = 1-based, xp = "...", time = <epoch> }

When a book opens and that file names the same book (and is less than 60 seconds old), KOReader
jumps there and deletes the file whether or not the jump worked.

The jump is a peek: the place the reader was at goes onto KOReader's location history first (so
Back returns there), and it stays the book's saved reading position until they go back or read on
(EPUBs; see "reading position (peek)" below).

Exports run on start-up (including every book that already has highlights, read straight from
the sidecars), whenever the reading history changes, and whenever a book saves its settings
(closing a book, adding a highlight, ...). Everything here is wrapped in pcall: if any
of it fails KOReader carries on exactly as before.
]]

local logger = require("logger")
local lfs = require("libs/libkoreader-lfs")

-- ui/event is needed for GotoPage/GotoXPointer jumps; require it up front so a failure is logged.
local ok_event, Event = pcall(require, "ui/event")
if not ok_event then
    logger.warn("kolink: cannot load ui/event, page jumps will not work")
end

local OUT_DIR = "/storage/emulated/0/Document/KOLink" -- same constant as EXPORT_DIR in KOLinkModule.java and KOLINK_DIR in src/koreader.ts
local HISTORY_OUT = OUT_DIR .. "/history.txt"
local INDEX_OUT = OUT_DIR .. "/index.txt"
local GOTO_FILE = OUT_DIR .. "/goto.lua"
local ok_ds, DocSettings = pcall(require, "docsettings")
if not ok_ds then DocSettings = nil end
local GOTO_MAX_AGE = 60 -- seconds; ignore jump requests older than this

local function ensureDir()
    local ok = lfs.attributes(OUT_DIR, "mode")
    if ok ~= "directory" then
        os.execute('mkdir -p "' .. OUT_DIR .. '"')
    end
end

local function writeFile(path, content)
    local f, err = io.open(path, "w")
    if not f then
        logger.warn("kolink: cannot write " .. path, err)
        return false
    end
    f:write(content)
    f:close()
    return true
end

-- Short, stable hash of the full path, appended to export file names so books with the same
-- base name (or long titles sharing their first characters) can't overwrite each other.
local function pathHash(path)
    local h = 5381
    for i = 1, #path do
        h = ((h * 33) + path:byte(i)) % 4294967296
    end
    return string.format("%x", h)
end

local function safeName(path)
    local name = path:match("([^/]+)$") or path
    name = name:gsub("%.[%w]+$", ""):gsub("[^%w%-_ ]", "_"):gsub("%s+", "_")
    if #name > 60 then name = name:sub(1, 60) end
    return name
end

local function exportFileFor(path)
    return safeName(path) .. "-" .. pathHash(path) .. ".lua"
end

-- ---------------------------------------------------------------- reading history

local function exportHistory()
    local ok_hist, ReadHistory = pcall(require, "readhistory")
    if not ok_hist or not ReadHistory or not ReadHistory.hist then return end
    ensureDir()
    local lines = {}
    for _, item in ipairs(ReadHistory.hist) do
        if item.file then
            local title = tostring(item.text or ""):gsub("[\r\n\t]+", " ")
            lines[#lines + 1] = string.format("%d\t%s\t%s", item.time or 0, item.file, title)
        end
    end
    writeFile(HISTORY_OUT, table.concat(lines, "\n") .. (#lines > 0 and "\n" or ""))
end

-- ---------------------------------------------------------------- highlights

-- The annotation's position, split the way the plugin needs it:
--   EPUB: xpointer string -> xp
--   PDF:  numeric page (1-based) -> page
local function annoPosition(a)
    if type(a.page) == "number" then
        return nil, a.page
    end
    local pos = a.pos0 or a.pos1
    if type(pos) == "string" then
        return pos, nil
    elseif type(pos) == "table" and type(pos.page) == "number" then
        return nil, pos.page
    end
    if type(a.xpointer) == "string" then
        return a.xpointer, nil
    end
    return nil, nil
end

local function annoTime(a)
    local d = a.datetime
    if type(d) == "number" then return d end
    if type(d) == "table" and type(d.year) == "number" then
        local ok, t = pcall(os.time, d)
        if ok then return t end
    end
    if type(d) == "string" then
        local y, mo, da, h, mi, s = d:match("(%d+)%-(%d+)%-(%d+)[ T](%d+):(%d+):(%d+)")
        if y then
            local ok, t = pcall(os.time, { year = y, month = mo, day = da, hour = h, min = mi, sec = s })
            if ok then return t end
        end
    end
    return 0
end

local function collectAnnotations(doc_settings)
    if not doc_settings then return nil end
    local annos = doc_settings.data and doc_settings.data.annotations
    if not annos then return nil end
    local parts = {}
    for _, a in ipairs(annos) do
        if type(a) == "table" and type(a.text) == "string" and #a.text > 0 then
            local xp, page = annoPosition(a)
            local note = a.notes or a.note
            parts[#parts + 1] = string.format(
                '{page=%s, xp=%s, text=%q, note=%s, chapter=%s, when=%d}',
                page and tostring(page) or "nil",
                xp and string.format("%q", xp) or "nil",
                a.text:gsub("[\r\n\t]+", " "),
                (type(note) == "string" and #note > 0) and string.format("%q", note:gsub("[\r\n\t]+", " ")) or "nil",
                (type(a.chapter) == "string" and #a.chapter > 0) and string.format("%q", a.chapter) or "nil",
                annoTime(a))
        end
    end
    if #parts == 0 then return nil end
    return table.concat(parts, ", ")
end

-- path -> export file name, kept in sync with index.txt so the plugin can look files up
local exports = {}

local function writeIndex()
    local lines = {}
    for path, file in pairs(exports) do
        lines[#lines + 1] = path .. "\t" .. file
    end
    table.sort(lines)
    writeFile(INDEX_OUT, table.concat(lines, "\n") .. (#lines > 0 and "\n" or ""))
end

local function exportBook(doc_settings)
    if not doc_settings or not doc_settings.data then return end
    local path = doc_settings.data.doc_path
    if not path then return end
    local body = collectAnnotations(doc_settings)
    local file = exports[path] or exportFileFor(path)
    if not body then
        -- No highlights left (all deleted): drop the stale export and its index entry. Check the
        -- disk too, so a file left over from an earlier session is cleaned even if this run never
        -- registered the book in `exports`.
        local full = OUT_DIR .. "/" .. file
        if lfs.attributes(full, "mode") == "file" then os.remove(full) end
        if exports[path] then
            exports[path] = nil
            writeIndex()
        end
        return
    end
    ensureDir()
    writeFile(OUT_DIR .. "/" .. file, string.format(
        'return {\n  book = %s,\n  updated = %d,\n  annotations = {\n    %s,\n  },\n}\n',
        string.format("%q", path), os.time(), body))
    if exports[path] ~= file then
        exports[path] = file
        writeIndex()
    end
end

-- Export every book that already has highlights, straight from the sidecars. Without this,
-- a book highlighted days ago and not reopened since would never get an export file, and
-- KOLink would show no highlights for it. Runs once at load, not on every book open.
--
-- KOReader keeps a book's sidecar (book.sdr/metadata.<ext>.lua) in one of three places, set in
-- its Book metadata location menu: next to the book ("doc", the default), under koreader/docsettings
-- ("dir") or under koreader/hashdocsettings ("hash"). The last two are folders of their own, so
-- they're walked whole. Sidecars next to books are spread over the library, so for those the books
-- in the reading history are looked up one by one.
local function exportAllSidecars()
    local count, done = 0, {}
    local function export(file, doc_path)
        if done[file] then return end
        done[file] = true
        local stored = select(2, pcall(dofile, file))
        if type(stored) ~= "table" or not stored.annotations or #stored.annotations == 0 then return end
        if doc_path and not stored.doc_path then stored.doc_path = doc_path end -- older sidecars lack it
        local ok_e, err_e = pcall(exportBook, { data = stored })
        if not ok_e then logger.warn("kolink: sidecar export failed:", err_e) end
        count = count + 1
    end
    local function walk(dir)
        local ok, iter, obj = pcall(lfs.dir, dir)
        if not ok or not iter then return end
        for name in iter, obj do
            if name ~= "." and name ~= ".." then
                local full = dir .. "/" .. name
                local mode = lfs.attributes(full, "mode")
                if mode == "directory" then
                    walk(full)
                elseif mode == "file" and name:match("^metadata%.[^/]+%.lua$") then
                    export(full)
                end
            end
        end
    end
    local function storage(location, fallback)
        local ok, dir = pcall(function() return DocSettings.getSidecarStorage(location) end)
        return ok and dir or fallback
    end
    for _, dir in ipairs({ storage("dir", "/storage/emulated/0/koreader/docsettings"),
                           storage("hash", "/storage/emulated/0/koreader/hashdocsettings") }) do
        if lfs.attributes(dir, "mode") == "directory" then
            local ok_d = pcall(walk, dir)
            if not ok_d then logger.warn("kolink: cannot scan " .. dir) end
        end
    end
    -- next to the book: each book in the reading history
    local ok_hist, ReadHistory = pcall(require, "readhistory")
    if DocSettings and ok_hist and ReadHistory and ReadHistory.hist then
        for _, item in ipairs(ReadHistory.hist) do
            local path = item.file
            local ok_p, file = pcall(function()
                return DocSettings:getSidecarDir(path, "doc") .. "/" .. DocSettings.getSidecarFilename(path)
            end)
            if path and ok_p and file and lfs.attributes(file, "mode") == "file" then export(file, path) end
        end
    end
    if count > 0 then logger.info("kolink: exported highlights for", count, "books") end
end

-- ---------------------------------------------------------------- reading position (peek)

-- A tapped link is a peek at a highlight, not reading. KOReader would save the highlight as the
-- book's last position (on close, when the app goes to the background, and on its autosave timer),
-- so the place the reader was at would be gone the next time the book opens. While a peek is on,
-- every save writes the place they were at instead.
--
-- The peek ends, and KOReader saves the current page as usual again, when the reader
--   * goes Back to where they were (KOReader's "previous location"),
--   * is on the page they came from at a save, however they got there, or
--   * has read on past both that page and the highlight's page: that is reading, not peeking.
-- It also ends when the book closes: the next open starts from the saved (kept) position.
-- EPUBs only (ui.rolling); a PDF's last page is saved as KOReader always did.
local peek -- { ui = <ReaderUI>, from = <xpointer before the jump>, to = <xpointer jumped to>,
           --   percent = <progress before the jump>, closed = <true once the document has closed> }

local function pageOf(ui, xp)
    local ok, page = pcall(function() return ui.document:getPageFromXPointer(xp) end)
    if ok and type(page) == "number" then return page end
    return nil
end

local function endPeek(why)
    if not peek then return end
    peek = nil
    logger.info("kolink: peek over (" .. why .. "), saving the current page again")
end

-- Works out, while the document is still open, whether the peek has ended. Page numbers are worked
-- out afresh each time: a font or margin change mid-peek renumbers the book.
local function checkPeek(ui)
    if not peek or peek.ui ~= ui or peek.closed then return end
    local cur, from = pageOf(ui, ui.rolling.xpointer), pageOf(ui, peek.from)
    if not cur or not from then
        endPeek("can't tell where the reader is") -- when unsure, behave like plain KOReader
    elseif cur == from then
        endPeek("back on the page the reader came from")
    elseif cur > math.max(from, pageOf(ui, peek.to) or from) then
        endPeek("the reader has read on")
    end
end

-- Where the reader is and how far through the book, taken before the jump (the progress shown in
-- the file browser is saved next to the position, and the jump changes it too).
local function readingPosition(ui)
    local from = ui.rolling and ui.rolling.xpointer
    if not from then return nil end
    local percent = ui.view and ui.view.footer and ui.view.footer.percent_finished
    if type(percent) ~= "number" then percent = ui.doc_settings:readSetting("percent_finished") end
    return { from = from, percent = percent }
end

-- `before` is what readingPosition() gave before the jump to `to`.
local function startPeek(ui, before, to)
    peek = { ui = ui, from = before.from, to = to, percent = before.percent }
    logger.info("kolink: peek started, keeping the reading position at", before.from)
end

-- Runs right after KOReader has put the current page into the book's settings (SaveSettings).
local function keepReadingPosition(ui)
    if not peek or peek.ui ~= ui then return end
    if ui.document then checkPeek(ui) end -- no document: the book has closed, the last check stands
    if not peek then return end
    ui.doc_settings:saveSetting("last_xpointer", peek.from)
    if type(peek.percent) == "number" then
        ui.doc_settings:saveSetting("percent_finished", peek.percent)
    end
    logger.info("kolink: kept the reading position at", peek.from)
end

-- The book is closing (the document is still open here; the save that follows may come after it
-- has gone, so this is the last moment the pages can be compared).
local function peekOnClose(ui)
    if not peek or peek.ui ~= ui then return end
    checkPeek(ui)
    if peek then peek.closed = true end
end

-- KOReader went back (or forward) through its location history.
local function peekOnRestore(ui, location)
    if not peek or peek.ui ~= ui then return end
    if type(location) == "table" and location.xpointer == peek.from then
        endPeek("the reader went back")
    end
end

-- ---------------------------------------------------------------- jump requests

local function handleGotoRequest(ui)
    if not ui or not ui.document then return end
    local f = io.open(GOTO_FILE, "r")
    if not f then return end
    f:close()
    local ok, req = pcall(dofile, GOTO_FILE)
    -- Delete the request whatever happens: a stale one must never fire days later.
    os.remove(GOTO_FILE)
    if not ok or type(req) ~= "table" then
        logger.warn("kolink: bad goto.lua, ignoring:", ok and ("not a table: " .. tostring(req)) or req)
        return
    end
    if req.book ~= ui.document.file then return end -- request is for another book
    if type(req.time) == "number" and (os.time() - req.time) > GOTO_MAX_AGE then
        logger.info("kolink: goto request too old, ignoring")
        return
    end
    if not ok_event then
        logger.warn("kolink: ui/event unavailable, cannot jump")
        return
    end
    -- Put where the reader is on KOReader's location history first, so Back returns there. This
    -- runs straight after the book opened, so "where the reader is" is the saved reading position.
    local function rememberLocation()
        local ok, err = pcall(function() ui.link:addCurrentLocationToStack() end)
        if not ok then logger.warn("kolink: could not add the current location to the history:", err) end
    end
    local jumped = false
    if req.xp then
        local before = readingPosition(ui)
        -- A highlight on the page the reader is already on is no jump: nothing to go back to and
        -- nothing to keep (they'll most likely read on from here).
        local from_page, to_page = before and pageOf(ui, before.from), pageOf(ui, req.xp)
        local elsewhere = before ~= nil and not (from_page and from_page == to_page)
        if elsewhere then rememberLocation() end
        jumped = pcall(function() ui:handleEvent(Event:new("GotoXPointer", req.xp, req.xp)) end)
        if jumped and elsewhere then startPeek(ui, before, req.xp) end
    elseif req.page then
        rememberLocation()
        jumped = pcall(function() ui:handleEvent(Event:new("GotoPage", req.page)) end)
    end
    if jumped then
        logger.info("kolink: jumped to requested position")
    else
        logger.warn("kolink: could not jump to requested position")
    end
end

-- ---------------------------------------------------------------- hooks

local function hook(mod, fname, fn)
    local ok_m, m = pcall(require, mod)
    if not ok_m or not m or type(m[fname]) ~= "function" then
        logger.warn("kolink: cannot hook " .. mod .. "." .. fname)
        return
    end
    local original = m[fname]
    m[fname] = function(self, ...)
        local r1, r2, r3 = original(self, ...)
        local ok, err = pcall(fn, self, ...)
        if not ok then logger.warn("kolink: " .. mod .. "." .. fname .. " hook failed:", err) end
        return r1, r2, r3
    end
end

hook("readhistory", "_flush", function() exportHistory() end)
hook("docsettings", "flush", function(self, data) exportBook(self) end)

-- Keep the reading position through a peek (see "reading position" above). ReaderRolling is the
-- EPUB side of the reader: its onSaveSettings writes last_xpointer, which is what gets replaced.
hook("apps/reader/modules/readerrolling", "onSaveSettings", function(self) keepReadingPosition(self.ui) end)
hook("apps/reader/modules/readerrolling", "onRestoreBookLocation", function(self, location) peekOnRestore(self.ui, location) end)
-- This one must run before KOReader's own handler, while the document is still open.
do
    local ok_m, Rolling = pcall(require, "apps/reader/modules/readerrolling")
    if ok_m and Rolling and type(Rolling.onCloseDocument) == "function" then
        local orig_close = Rolling.onCloseDocument
        Rolling.onCloseDocument = function(self, ...)
            local ok, err = pcall(peekOnClose, self.ui)
            if not ok then logger.warn("kolink: peek check on close failed:", err) end
            return orig_close(self, ...)
        end
    else
        logger.warn("kolink: cannot hook readerrolling.onCloseDocument")
    end
end

-- Export straight away, and act on any pending jump request once the book is up. Note: init()
-- consumes postReaderReadyCallback itself and nils it afterwards, so we handle the request here,
-- right after the original init has returned (the reader is ready at that point).
local ok_rr, ReaderUI = pcall(require, "apps/reader/readerui")
if ok_rr and ReaderUI then
    local orig_init = ReaderUI.init
    ReaderUI.init = function(self, ...)
        -- A new book view: the one before it has closed and saved by now, so its peek is done with.
        peek = nil
        local r1, r2, r3 = orig_init(self, ...)
        local ok, err = pcall(function()
            exportHistory()
            local ok2, err2 = pcall(handleGotoRequest, self)
            if not ok2 then logger.warn("kolink: goto failed:", err2) end
            -- Export this book's highlights straight away too: the plugin should see them
            -- without waiting for the book to be closed and its settings flushed.
            local ok3, err3 = pcall(exportBook, self.doc_settings)
            if not ok3 then logger.warn("kolink: book export failed:", err3) end
        end)
        if not ok then logger.warn("kolink: setup failed:", err) end
        return r1, r2, r3
    end
end

exportHistory()
exportAllSidecars()
writeIndex()
logger.info("kolink: export patch loaded -> " .. OUT_DIR)