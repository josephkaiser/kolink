-- Unit test for the "reading position (peek)" block in 2-kolink-export.lua: a tapped link must not
-- move the book's saved reading position, unless the reader goes back or reads on.
-- Like test-naming.lua it slices the real code out of the patch, so it tests what ships. Run with:
--   luajit koreader-patches/test-peek.lua
local here = debug.getinfo(1, 'S').source:match('@(.*)') or ''
local dir = here:match('^(.*)[/\\]') or '.'
local f = assert(io.open(dir .. '/2-kolink-export.lua', 'r'))
local src = f:read('*a')
f:close()

local start = src:find('-- ---------------------------------------------------------------- reading position (peek)', 1, true)
local stop = src:find('-- ---------------------------------------------------------------- jump requests', 1, true)
assert(start and stop and start < stop, 'could not locate the peek block in the patch')
local block = 'local logger = { info = function() end, warn = function() end }\n' .. src:sub(start, stop - 1)
    .. '\nreturn { before = readingPosition, start = startPeek, save = keepReadingPosition, close = peekOnClose, restore = peekOnRestore,'
    .. ' on = function() return peek ~= nil end }'

local failures = 0
local function check(name, cond)
    print((cond and 'PASS' or 'FAIL') .. '  ' .. name)
    if not cond then failures = failures + 1 end
end

-- A stand-in book: xpointers are "p<page>" strings, so the page of one is its number.
local function newReader(page)
    local ui = { saved = {} }
    ui.rolling = { xpointer = 'p' .. page }
    ui.document = { getPageFromXPointer = function(_, xp) return tonumber(xp:match('^p(%d+)$')) end }
    ui.view = { footer = { percent_finished = page / 100 } }
    ui.doc_settings = {
        saveSetting = function(_, k, v) ui.saved[k] = v end,
        readSetting = function(_, k) return ui.saved[k] end,
    }
    -- what KOReader does on SaveSettings, followed by the patch's hook
    function ui.save(M)
        ui.saved.last_xpointer = ui.rolling.xpointer
        ui.saved.percent_finished = (tonumber(ui.rolling.xpointer:match('%d+')) or 0) / 100
        M.save(ui)
    end
    -- what KOReader does on closing a book: CloseDocument, the document goes, then the save
    function ui.close(M)
        M.close(ui)
        ui.document = nil
        ui.save(M)
    end
    -- turning to a page moves the footer's progress with it, as KOReader's footer does
    function ui.turnTo(p)
        ui.rolling.xpointer = 'p' .. p
        ui.view.footer.percent_finished = p / 100
    end
    return ui
end

-- A link tap from page `from` to a highlight on page `to`: fresh copy of the patch code each time.
local function tap(from, to)
    local M = assert(loadstring(block))()
    local ui = newReader(from)
    local before = M.before(ui) -- same order as the patch: note the place, jump, start the peek
    ui.turnTo(to)
    M.start(ui, before, 'p' .. to)
    return M, ui
end

do -- look at the highlight, close the book
    local M, ui = tap(30, 10)
    ui.close(M)
    check('peek back, then close: position kept', ui.saved.last_xpointer == 'p30')
    check('peek back, then close: progress kept', ui.saved.percent_finished == 0.30)
end

do -- saves while the book stays open (app to the background, autosave)
    local M, ui = tap(30, 10)
    ui.save(M)
    check('save during a peek: position kept', ui.saved.last_xpointer == 'p30')
    ui.turnTo(12)
    ui.save(M)
    check('a few pages on from the highlight: still kept', ui.saved.last_xpointer == 'p30')
    ui.close(M)
    check('...and kept on close', ui.saved.last_xpointer == 'p30')
end

do -- Back, then carry on as usual
    local M, ui = tap(30, 10)
    ui.turnTo(30)
    M.restore(ui, { xpointer = 'p30' })
    check('Back ends the peek', not M.on())
    ui.turnTo(25)
    ui.close(M)
    check('after Back the current page is saved, even an earlier one', ui.saved.last_xpointer == 'p25')
end

do -- paged back to where they were without using Back
    local M, ui = tap(30, 10)
    ui.turnTo(30)
    ui.save(M)
    check('on the page they came from at a save: peek over', not M.on())
    ui.turnTo(31)
    ui.close(M)
    check('...and reading on is saved', ui.saved.last_xpointer == 'p31')
end

do -- highlight a page or two ahead, then read on from it
    local M, ui = tap(9, 10)
    ui.turnTo(14)
    ui.close(M)
    check('read on past the highlight: current page saved', ui.saved.last_xpointer == 'p14')
end

do -- highlight far ahead, only looked at
    local M, ui = tap(10, 80)
    ui.close(M)
    check('peek ahead, then close: position kept', ui.saved.last_xpointer == 'p10')
end

do -- highlight behind, but the reader pages all the way past where they were
    local M, ui = tap(30, 10)
    ui.turnTo(31)
    ui.save(M)
    check('read on past where they were: current page saved', ui.saved.last_xpointer == 'p31')
end

do -- read on, and only the close notices (no save in between)
    local M, ui = tap(30, 28)
    ui.turnTo(35)
    ui.close(M)
    check('read on, noticed at close: current page saved', ui.saved.last_xpointer == 'p35')
end

do -- another book's reader is never touched
    local M, ui = tap(30, 10)
    local other = newReader(5)
    other.save(M)
    check('a different reader saves its own page', other.saved.last_xpointer == 'p5')
    M.restore(other, { xpointer = 'p30' })
    check('...and its Back leaves the peek alone', M.on())
    ui.close(M)
    check('...which still holds', ui.saved.last_xpointer == 'p30')
end

do -- a highlight whose xpointer no longer resolves
    local M, ui = tap(30, 10)
    ui.rolling.xpointer = 'gone'
    ui.save(M)
    check("can't tell the page: falls back to plain KOReader", not M.on() and ui.saved.last_xpointer == 'gone')
end

print(failures == 0 and '\nALL PASS' or ('\n' .. failures .. ' FAILURES'))
os.exit(failures == 0 and 0 or 1)
