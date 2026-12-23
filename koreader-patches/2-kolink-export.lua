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
    local jumped = false
    if req.xp then
        jumped = pcall(function() ui:handleEvent(Event:new("GotoXPointer", req.xp, req.xp)) end)
    elseif req.page then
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
        if not ok then logger.warn("kolink: export failed:", err) end
        return r1, r2, r3
    end
end

hook("readhistory", "_flush", function() exportHistory() end)
hook("docsettings", "flush", function(self, data) exportBook(self) end)

-- Export straight away, and act on any pending jump request once the book is up. Note: init()
-- consumes postReaderReadyCallback itself and nils it afterwards, so we handle the request here,
-- right after the original init has returned (the reader is ready at that point).
local ok_rr, ReaderUI = pcall(require, "apps/reader/readerui")
if ok_rr and ReaderUI then
    local orig_init = ReaderUI.init
    ReaderUI.init = function(self, ...)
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