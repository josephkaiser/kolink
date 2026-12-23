# KOLink (in progress)

A Supernote plugin that links a KOReader highlight onto a note page. Tapping the link reopens
KOReader at that passage.

Built in `plugin/`: one sidebar button opens a picker (recent books from KOReader's reading history,
then that book's highlights); picking one writes the highlighted words on the page as a link to
KOLink's own 127.0.0.1 server, which sets KOReader's last position and opens the book there.
Build with `cd plugin && npm run build` → `build/outputs/KOLink.snplg`; push with `npm run push`.

## Flow

1. Highlight a passage in KOReader (KOReader saves it in the book's sidecar file).
2. Open a note in Supernote and tap **KOLink** in the sidebar.
3. Pick the highlight. The newest one from the book you read last is on top, so it's usually one tap.
4. A text link appears on the page, labeled with the highlighted words.
5. Later, tap the link: KOReader opens the book at that highlight.

## Notes

Using this plugin does not require patching KOReader, unless you wish to have the functionality to jump to the specific highlight page. Without the patch, links just open the book to your last saved page.
