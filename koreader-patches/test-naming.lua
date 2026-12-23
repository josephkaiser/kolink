-- Unit test for the export-naming logic in 2-kolink-export.lua (TODO: "Export names collide").
-- It pulls the real pathHash/safeName/exportFileFor functions straight out of the patch source, so
-- the test exercises the code that actually ships rather than a copy. Run with:
--   luajit koreader-patches/test-naming.lua
local here = debug.getinfo(1, 'S').source:match('@(.*)') or ''
local dir = here:match('^(.*)[/\\]') or '.'
local patch_path = dir .. '/2-kolink-export.lua'

local f = assert(io.open(patch_path, 'r'), 'cannot open ' .. patch_path)
local src = f:read('*a')
f:close()

-- Slice out the self-contained naming block (pathHash, safeName, exportFileFor) and eval it.
local start = src:find('local function pathHash', 1, true)
local stop = src:find('-- ---------------------------------------------------------------- reading history', start, true)
assert(start and stop, 'could not locate the naming block in the patch')
local block = src:sub(start, stop - 1)
local chunk = assert(loadstring(block .. '\nreturn {pathHash=pathHash, safeName=safeName, exportFileFor=exportFileFor}'))
local M = chunk()

local failures = 0
local function check(name, cond)
    print((cond and 'PASS' or 'FAIL') .. '  ' .. name)
    if not cond then failures = failures + 1 end
end

-- The three collision cases from the TODO, plus a couple of controls.
local books = {
    '/sdcard/Document/Foo.epub',
    '/sdcard/Document/Foo.pdf',
    '/sdcard/a/Foo.epub',
    '/sdcard/b/Foo.epub',
    '/sdcard/Document/The Complete Works of Nobody Volume One (Annotated Edition).epub',
    '/sdcard/Document/The Complete Works of Nobody Volume Two (Annotated Edition).epub',
    '/sdcard/Document/Méditations de Marc Aurèle.epub', -- non-ASCII title
}

-- Every book gets a distinct export file name.
local seen = {}
for _, p in ipairs(books) do
    local name = M.exportFileFor(p)
    check('distinct name for ' .. p, not seen[name])
    seen[name] = p
    -- format: <safe>-<hash>.lua
    check('  format <safe>-<hash>.lua for ' .. p, name:match('^[%w%-%_ ]+%-%x+%.lua$') ~= nil)
end

-- Determinism: same path always yields the same name.
check('deterministic', M.exportFileFor('/sdcard/Document/Foo.epub') == M.exportFileFor('/sdcard/Document/Foo.epub'))

-- The hash differs for different paths even when the safe prefix is identical.
check('hash differs for Foo.epub vs Foo.pdf',
    M.pathHash('/sdcard/Document/Foo.epub') ~= M.pathHash('/sdcard/Document/Foo.pdf'))

-- safeName strips the extension and replaces spaces/punctuation.
check('safeName strips extension', M.safeName('/x/My Book.epub') == 'My_Book')
check('safeName keeps dashes/underscores', M.safeName('/x/my-book_v2.epub') == 'my-book_v2')

print(failures == 0 and '\nALL PASS' or ('\n' .. failures .. ' FAILURES'))
os.exit(failures == 0 and 0 or 1)