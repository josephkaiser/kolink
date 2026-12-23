# KOLink (in progress)

A Supernote plugin that links a KOReader highlight onto a note page. Tapping the link reopens
KOReader at that passage. Everything happens on the tablet: no server, no account, no network.

Built in `plugin/`: one sidebar button opens a picker (recent books from KOReader's reading history,
then that book's highlights); picking one writes the highlighted words on the page as a link to
KOLink's own 127.0.0.1 server, which sets KOReader's last position and opens the book there.
Build with `cd plugin && npm run build` → `build/outputs/KOLink.snplg`; push with `npm run push`.

## The flow

1. Highlight a passage in KOReader (KOReader saves it in the book's sidecar file).
2. Open a note in Supernote and tap **KOLink** in the sidebar.
3. Pick the highlight. The newest one from the book you read last is on top, so it's usually one tap.
4. A text link appears on the page, labeled with the highlighted words.
5. Later, tap the link: KOReader opens the book at that highlight.

This is the same pull pattern as Margin's Drop: do the thing in one place, then tap to bring it in where
you want it. It suits Supernote plugins, which only run when tapped.

## What comes from Margin

- `../margin/margin/plugin/native/src/com/margin/launcher/MarginLauncherModule.java`: the link server on
  127.0.0.1 (Supernote only hands http links to Android, through the browser), writing `last_xpointer`
  / `last_page` into KOReader's sidecar, and opening KOReader with an Intent.
- `../margin/margin/plugin/native/build.sh`: builds that module into `app.npk` without Gradle.
- `../margin/margin/plugin/src/books.ts`: `koreaderUrl` (the link's URL) and `writeLinks` (`insertTextLink` on the page).
- `../margin/margin/server/highlights.py`: how highlights are read out of sidecars today (server side; KOLink
  would do it on the tablet).

## New work

- ~~Find the last-read book~~: done — KOReader's history is `/storage/emulated/0/koreader/history.lua`
  (a Lua table of `{time, file}`, newest first; on Android its data dir is Internal Storage/koreader/).
- ~~Read that book's sidecar and list highlights~~: done — `<book>.sdr/metadata.<ext>.lua`, parsed in TS.
- ~~The picker panel, and inserting the chosen link~~: done. Untested on a real Nomad yet.

## Rough edges to settle

- PDF links are untested and not supported yet; EPUB highlights are the tested path.
- The link server lives in the Supernote app's plugin process. If Android kills it, a tap shows a dead
  page until the plugin loads again.
- Each tap goes through the browser and leaves a tab saying "Opening in KOReader…".

## Before release

- Read Ratta's plugin review rules ("Plugin Review Process & Publishing Requirements", r/Supernote_dev)
  and the `sn-plugin-lib` license. InkHub lists plugins only after Ratta's review.
- This is its own repo, spun out of Margin. Copy code in from Margin; never pull Margin's history or
  personal setup (hostnames, tokens, server config) along with it.
- Name: as of 2026-12-14, no KOReader plugin and no Supernote/InkHub plugin called KOLink turned up.
- Neighbors worth telling: liketheduck's
  [Supernote KOSync](https://github.com/liketheduck/supernote-kosync-plugin) (reading position sync) and
  [KOReader Harmonizer](https://github.com/liketheduck/supernote-koreader-harmonizer) (highlights to Digest).
