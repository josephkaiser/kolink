# KOLink review: TODO

Review of the first working version (2026-12-16). `npm run typecheck` and `npm run test:lua` both pass.
Items are ordered by severity in each section. `file:line` refers to the code as it was at review time.

## Bugs (fix before calling it working)

- [ ] **PDF links: untested, not supported yet.** (Owner uses epubs only; keep this here for later.)
  `koreader-patches/2-kolink-export.lua:87` exports `pos = a.pos0 or a.pos1`.
  For PDFs `pos0` is a table (`{page=, x=, y=}`), so `tostring(pos)` writes `"table: 0x…"`. On the TS side,
  `koreader.ts:90` treats any string that isn't all digits as an xpointer, so every PDF highlight gets
  `xp=table: 0x…` and the jump fails. `koreader.ts` also never reads `a.page`, the only correct field
  for PDFs.
  Fix: in the patch, write `xp` only when `a.page`/`pos0` is a string (EPUB) and `page` only when `a.page`
  is a number (PDF). In TS, read `a.page` for the page and `a.xp` for the xpointer, and drop the
  guessing from `pos`.
- [ ] **`Event` is never required in the patch.** `2-kolink-export.lua:160` calls `Event:new("GotoPage", …)`
  but there's no `local Event = require("ui/event")`. The error is caught by `pcall`, so page jumps fail
  without any message.
- [ ] **Export file name differs between Lua and TS for non-ASCII titles.** Lua `safeName`
  (`2-kolink-export.lua:54`) works on bytes: `é` becomes `__` and the 60-character limit counts bytes.
  TS `exportFile` (`koreader.ts:63`) works on UTF-16 code units: `é` becomes `_`. The two extension
  patterns also differ (`%.[%w]+$` vs `\.[^.]*$`). Any book with an accented, Cyrillic or CJK name
  shows "No highlights".
  Fix: write the export name into the data instead of computing it twice. Either add an `index.txt`
  (`path<TAB>exportfile`) or add an export-file column to `history.txt`, and have TS look it up.
- [ ] **Export names collide.** `Foo.epub` and `Foo.pdf`, the same file name in two folders, and two long
  titles that share their first 60 characters all map to the same `<name>.lua`. The plugin then shows
  the other book's highlights. Add a short hash of the full path to the name. In `highlights()`, check
  `meta.book === book` and refuse the file if they differ.
- [ ] **Deleting the last highlight leaves a stale export.** `collectAnnotations` returns `nil` when there
  are no annotations, and `exportBook` then returns without writing anything, so the old `<book>.lua`
  stays and the picker keeps showing deleted highlights. When a book has no annotations, write an
  empty export or `os.remove` the file.
- [x] **The picker shows "No reading history found" while it loads.** The loading state is
  `{ name: 'books', books: [] }` (`Picker.tsx:18`, `:27`), which renders the empty-history message
  (`Picker.tsx:56`). You see it on first open and again after every book tap. On e-ink that means an
  extra full redraw of the wrong text. Add a real `{ name: 'loading' }` screen.
  (code only — the load completes in under a second, too fast to screenshot; the busy flag keeps the
  empty-history message from ever showing)
- [x] **"Try again" doesn't try again.** `Picker.tsx:50` sets `books: []`, which shows "No reading history"
  and never fetches again. Put the fetch in a `load()` function and call it from both the effect and
  the button. (verified on device: tapping it re-runs the fetch)
- [ ] **The empty-history message is out of date.** `Picker.tsx:60` points users to
  `/storage/emulated/0/koreader/history.lua`. The plugin actually reads
  `Document/KOLink/history.txt`, which exists only if the KOReader patch is installed. The usual
  reason for an empty list is a missing patch, so the message should say that: "Install
  2-kolink-export.lua into koreader/patches/ and restart KOReader."
- [x] **Highlights aren't newest first.** The docs, `koreader.ts:68` and the README all promise "newest
  first", but the export keeps sidecar order, which is book position. Export `a.datetime` and sort by
  it in TS. Export `a.chapter` and `a.note` too: `Highlight.chapter/note/when` are always `''` right
  now, so the meta line always falls back to the page. (verified on device: dates descend)
- [x] **Bookmarks show up as empty rows.** `annotations` includes bookmarks, which have no `pos0`/`text`.
  They become `text: ''` rows, and picking one inserts a link with an empty label. Skip entries without
  `text` (or without `pos0`) in the patch, and refuse empty labels in `writeLink`. (code only — the
  filter runs in both the Lua patch and `koreader.ts`; no bookmark rows were seen on the tablet)

## Jump (goto.lua) robustness

- [ ] **Old jump requests fire later.** `goto.lua` has no timestamp, and it is deleted only after a
  successful jump. Suppose a tap happens and KOReader doesn't reinit (the book was already open, or the
  intent was dropped), or the jump fails. The next time that book is opened by hand, days later, it
  jumps to the old passage. Write `time = os.time()` in `writeGoto` and ignore requests older than
  about 60 seconds. Delete the file whether or not the jump worked.
- [ ] **Tapping a link to the book that's already open.** Check on the device whether the VIEW intent
  re-runs `ReaderUI.init` for the book that's already open. If it doesn't, nothing reads `goto.lua`.
  A hook on `ReaderUI:onResume` (or on the Android resume event) could pick it up.
- [ ] **Move to the reader, not just the document.** `ui.document:gotoXPointer` (`:158`) moves the
  document but skips ReaderRolling's state and the location stack. Prefer
  `ui:handleEvent(Event:new("GotoXPointer", xp, xp))` and add the current location to
  `ui.link`'s stack first, so Back returns to where the user was. Consider deferring with
  `UIManager:nextTick` so nothing that runs later in startup overrides the jump.

## Performance

- [ ] **The full sidecar scan runs on every book open.** `exportAllSidecars()` walks `docsettings/`
  recursively, `dofile`s every sidecar and rewrites every export, both at load and in every
  `ReaderUI.init` (`:200`). With a large library, every book open gets slower. Run it once at load,
  or skip sidecars whose mtime is older than their export.
- [ ] **`exportHistory` runs twice at startup** (`:199` and `:213`). It's harmless but redundant.
- [ ] **`lua.ts` is O(n²).** `value()` does `s.slice(i)` for every scalar (`lua.ts:79`). A book with
  hundreds of highlights copies the remaining file once per value. Use a sticky regex (`/y`) with
  `lastIndex = i`.

## lua.ts correctness

- [ ] **The scalar regex isn't anchored.** `/-?\d+…|true|false|nil/.exec(s.slice(i))` (`lua.ts:79`)
  matches the next number anywhere ahead. Unexpected input then parses as a wrong value instead of
  failing. Anchor it (`^` or sticky), and check that the next character isn't part of an
  identifier.
- [ ] `[key]` parsing (`lua.ts:47-49`) assumes `]` and `=` come right after the key, with no
  whitespace before `]`. Skip whitespace, and check that each character is what's expected.
- [ ] Block comments `--[[ … ]]` are treated as line comments. The test only passes because its
  comment fits on one line.
- [ ] `\` followed by a newline in a Lua string is a literal newline, not a continuation. `quoted()`
  drops the newline and the whitespace after it, which is `\z` behavior. It doesn't matter for the
  current data, but it's wrong.
- [ ] `decodeUtf8` produces garbage on invalid or truncated sequences (it reads past the end and gets
  `NaN`). Fall back to U+FFFD.
- [ ] **The test depends on `/tmp/kolink-dbg/KOLink/`.** If that directory is missing, `readdirSync`
  throws and the whole test fails. Commit a few small, anonymized fixtures under
  `plugin/scripts/fixtures/` (include one PDF export, one non-ASCII title and one bookmark), and treat
  the device pull as optional. Also note that importing `.ts` needs Node ≥ 22.18 or 23.6, while
  `package.json` says `>=18`.

## Native module (KOLinkModule.java)

- [ ] **Only `.epub` and `.pdf` can be opened.** `KOLinkModule.java:140` rejects every other extension,
  and the MIME type at `:198` is either PDF or EPUB. KOReader users also read fb2, mobi, azw3, djvu,
  cbz and txt. Widen the check and map the MIME types, or send `*/*` with `setPackage(KOREADER)`.
- [ ] **The port is fixed and returned before the server starts.** `linkServer()` returns `PORT` as
  soon as `serving = true`, before the bind succeeds. If 47812 is taken, links get written to a dead
  port. (Margin uses 47811, so the two plugins don't clash.) Report the port only after the bind
  succeeds, for example with a latch, and show an error otherwise.
- [ ] **`serving` is static, but `serve()` synchronizes on the instance.** When the module is reloaded,
  two instances can race. The old thread also keeps the old `ctx`. Make the lock static and keep the
  context in a static reference (the application context).
- [ ] **The browser tab stays on "Opening in KOReader…"** (a rough edge in the README). Try returning a
  page that runs `history.back()` or `window.close()`, or a 204. Also read and discard the request
  headers before closing: closing with unread input can cause a TCP RST, which some browsers show as an
  error.
- [ ] **Anything on the device can open books.** Any app, and any web page through
  `<img src=http://127.0.0.1:47812/open?...>`, can make KOReader open any book and write `goto.lua`.
  The risk is low, but consider a per-install random token in the URL that the server checks.
- [ ] **Dead code:** `openInKOReader` and `listDir` aren't called from JS. Remove them, or note why
  they're kept.
- [ ] Stale comments: `open()`/`openInKOReader` say they return "the sidecar written", and the class
  doc says the module reads KOReader's history and sidecars. It now writes `goto.lua` and reads
  `Document/KOLink/`.
- [ ] **`native/build.sh` hides javac errors.** `javac … | grep -v warning: || true` throws away the
  exit status. A compile error then shows up as a confusing d8 failure, or `add-native.sh` (which
  sends output to `/dev/null`) ships a stale npk. Capture javac's exit code and fail on it.

## Plugin JS / UI

- [ ] **The config button has no listener.** `index.js:30` calls `registerConfigButton()` but never
  `registerConfigButtonListener` (Margin does). Check on the device what tapping it does; it probably
  opens a blank view that can't be closed. Either remove it or show the help or "patch installed?"
  status there.
- [ ] **There's no way back from the highlights list to the book list.** Add a "‹ Books" button.
- [ ] **`key={Date.now()}` in `App.tsx:41`** remounts the Picker on every App render, not only on each
  "pick". Use a counter in state that each `pick` job increments.
- [ ] `App.tsx` asks for file permissions even when KOReader is missing. Check KOReader first and
  request permissions only if it's there.
- [ ] **Decide whether FILE:WRITE is needed.** JS writes nothing: `goto.lua` is written by Java in the
  host process. AI_NOTES says the host refused FILE:WRITE. If it isn't needed, drop it from
  `PluginConfig.json` and `ensureFilePermissions`, since asking for less helps with Ratta's review.
  Also confirm that INTERNET is required for a loopback ServerSocket.
- [ ] `hasKOReader()` caches `false` forever (`links.ts:15`), so a failed first check never recovers
  until the plugin restarts. Cache only `true`.
- [ ] **Link placement uses hardcoded coordinates** (`links.ts:79-84`: 1200/1300/1700/1780). These
  are Nomad-sized and wrong on Manta (1920×2560). Clamping `right` to 1300 while `left` comes from the
  lasso can also give `left > right`. Use the page size from the API if there is one, and clamp both
  edges.
- [ ] Truncating the label with `slice(0, 80)` can split a surrogate pair (emoji) or a word. Cut on a
  word boundary with `Array.from`.
- [ ] Trim highlight text (`koreader.ts:85`) so a leading or trailing space doesn't end up in the
  label.
- [ ] `history.txt` has a title column that's never used. The picker shows the file name. Use the
  title, and fall back to the file name.
- [ ] Tabs in file names or titles break `history.txt`'s TSV. Strip `\t` in `exportHistory` along
  with `\r\n`.

## Repo / docs

- [ ] **Add a `.gitignore` before the first commit.** Nothing is committed yet, and `git add .` would
  pull in `plugin/node_modules/`, `plugin/build/`, `plugin/native/out/` and `.DS_Store`.
- [ ] **The README is out of date.** It says the server "sets KOReader's last position" (it writes
  `goto.lua` now), that history is read from `koreader/history.lua`, and that sidecars are "parsed in
  TS" (the plugin parses the patch's exports). It also doesn't say the KOReader patch is required or
  how to install it. Add a short install section: push the patch, restart KOReader, push the `.snplg`.
- [x] Only `docsettings/` sidecars are scanned. KOReader users can store sidecars next to the book or
  under hash names (`docsettings_dir` / "hash" location). Before release, support those or document
  the limitation. (Dec 2026: the start-up scan walks docsettings/ and hashdocsettings/ whole, and looks
  next to each book in the reading history; tested on the Mac with luajit and fake libraries in each layout.
  A book next to its sidecar that's no longer in the history shows up once it's opened again.)
- [ ] Hardcoded `/storage/emulated/0` paths are repeated in three places (Lua, TS, Java). Keep them,
  but add a comment in each place pointing to the other two (TS already does this for Lua).
