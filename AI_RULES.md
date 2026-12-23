# Standing rules for KOLink (loaded into every nvim AI chat here)

The owner wrote these. They apply in every chat; a message from the owner that says otherwise wins.

## The tablet

- Only touch the "KOLink test" note, KOReader, Settings and the KOLink plugin. The other notes are personal: don't open them.
- Don't close einkbro's tabs or force-stop it. Force-stopping KOReader is fine.
- No hand-made books, sidecars or settings in /sdcard/koreader or the Document folders. Don't change or delete the owner's highlights. To test something that needs a highlight, ask the owner to make one.
- Don't delete anything on the tablet that this chat didn't create.
- The owner reads epubs only. Leave PDF support alone unless asked.

## Testing

- Test on the tablet yourself with the device tool and screenshots. For a bug: reproduce it first, then fix it, then show it fixed.
- Do each tap test on a fresh page of the test note with one link on it, so a tap can't hit the wrong link.
- If something can't be caught by a screenshot (too fast, not visible), don't keep retrying: check it another way (logcat, a log line you add) or mark it "code only" and move on.
- If the same approach fails twice, stop and say what blocks it.
- If two instructions seem to conflict, say so in one line, follow the later one, and carry on.

## Code and commits

- Temporary helpers (a test button, debug logging) are fine while testing. Before each commit take them out, rebuild, reinstall, and check the build stamp in the panel. If a later step needs a helper again, put it back; that isn't a conflict.
- Commit after each step that passes its test. Don't commit a choice the owner was asked to make until they've made it.
- If a TODO.md item turns out to be fixed already, don't redo it: show the evidence, tick it, and move on.

## Asking the owner

- Ask only for what you can't do or decide yourself: a pen gesture, a choice between designs, a highlight to add. Set the tablet up first, then ask one clear question.

## Reporting

- End each turn with the claims table: claim | how checked (screenshot, device screen, logcat, code only) | result.
