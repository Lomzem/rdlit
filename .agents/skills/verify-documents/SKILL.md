---
name: verify-documents
description: "Check that the document storage in src/features/documents loses no edit and overwrites no text that the user has not seen. Use after a change to the journal, snapshots, undo, tab hand-over, retries, or save to disk, or to investigate a TLC counterexample or a replay failure."
---

# Verify document storage

An edit that the app shows as stored survives a crash, and a save never replaces a version of the file that the user has not seen. If either breaks, a user loses work and nothing tells them.

From the repository root, run `bun run verify:formal`. It takes about 70 seconds and does three things:

1. TLC explores every state of the models `spec/Journal.tla` and `spec/Disk.tla` within their bounds.
2. For each rule, TLC checks a mutant of the model and must find a violation. A line `FAIL ... catches the mutant` means that the rule can no longer fail.
3. Chromium replays random behaviors of both models against the real module, and compares what the module shows after each step.

It needs Java 11 or newer, on `PATH` or named by `JAVA`, and Chromium from `bun run browser`. `scripts/tlc.ts` downloads TLC 1.7.4 and checks its digest. The parts also run alone: `verify:journal`, `verify:progress`, `verify:disk`, `replay:journal`, and `replay:disk`.

Read each TLC result with /statechart. On a violation, tell the shortest path in the words of the app. For example: tab A sends an edit to IndexedDB and shows "saved" before the transaction completes. The tab crashes, and the edit is gone.

## Coverage

Sync commit of both rows: `9ac0c4b86295bc19fc4b4d72cfbea6a80a60d0b1`. Paths start at `src/features/documents/`. Comments in the models name the function behind each action.

| Model   | Covered code                                                                                                                                                                                                                        | Rules                                                                                                                                                                                                                                                                                                                                                                         | Bounds                                                                                                                                                                        |
| ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Journal | `keeper.ts` record, flush, #store, fail. `journal.ts` store, load, loadAfter. `history.ts` edit, undoLast, redoLast, replay. `document.ts` #handOver, #becomeWriter, #catchUp. `tabs.ts` locks and messages. `open.ts` attachKnown. | An acknowledged edit is never lost. Recovery equals a replay of all committed entries, with undo and redo. Only the lock owner writes. "Saved" is never early. An unstored edit stays in memory. A writer lets go only when all is stored.                                                                                                                                    | Two tabs, one crash, one full quota. Three entries for the safety rules. One entry for the two rules that something finally happens: an edit is stored, and a hand-over ends. |
| Disk    | `document.ts` #save, #replace, #replaceChosen, #intend, #adopt, refresh. `disk.ts` replaceFile. `journal.ts` page lists of the base.                                                                                                | An unseen text is never overwritten, also when it appears after the content check. A conflict shows a text of another program. The base was on disk, its whole text stays stored, and it changes only on open, on a save, or on an accepted conflict. The document moves to another file only after a save wrote its text there. Opening never drops an edit. Each save ends. | Two files, three new texts, one crash. Two new texts for the rule that each save ends.                                                                                        |

The replay takes 100 Journal traces of up to 45 steps and 200 Disk traces of up to 30 steps, with larger bounds than the exploration. The seeds are fixed, so each run takes the same traces. A pass covers these traces and bounds. It is no proof about all of the TypeScript code.

Assumptions:

- A strict IndexedDB transaction is atomic, and it is on disk when it completes. Web Locks grant in the order of the requests and free the lock of a dead tab.
- No other program writes between the last check of the file and its replacement. The browser has no atomic compare and replace, so the code cannot close this gap.
- A write by another program changes the size or the time of the file. Outside a save, the code compares the content instead.
- When the user chooses a file in the save dialog, the choice covers the text that the file holds then. A later write by another program ends the save with `changed`.
- The caller shows the conflict to the user before it passes the conflict back.

Left out of the models, and tested in `tests/documents` instead: the text arithmetic, the bound on old undo steps, deleted storage, a blocked database upgrade, files without a handle, files that cannot be read or written, a browser that keeps no data for the site, and a killed browser process. A file that opens without storage is a new document with its own ID, so the Journal model covers it from its first store. Two documents at once, and the identity check across documents, have only the tests in `documents.spec.ts`.

## Investigate and maintain

1. Run `git diff <sync commit> -- src/features/documents`. For each changed decision, find its action in the model. Check that one step of the model is still one step of the code: a new `await` or a second transaction splits a step.
2. If TLC breaks a rule of the unchanged model, the design has the defect. Repeat the shortest path against the module in a test. If the module does the wrong thing, report the steps and the lost text. If it does not, correct the model.
3. If a replay fails, the message gives the move, the state of the module, and the state of the model. Decide from the rule which one is wrong. `tests/documents/replay.ts` maps the actions to calls, and `tests/documents/gate.ts` holds the transactions, messages, and file writes. A timeout often means that the module takes a step that the model does not have.
4. If a mutant passes, the rule or its bounds are too weak. Correct them before you trust the rule.
5. For an intended change, update the action, the rule, its mutant, and the replay together. Never weaken a rule only to make the check pass. A new rule needs a `Mutant = "<rule>"` branch in the model, and `scripts/verify-formal.ts` finds it from the `.cfg` file.
6. Move the sync commit forward only after you confirm that the models describe the code at that commit. If earlier changes skipped this check, use /maintain-formal-verification-skill.
