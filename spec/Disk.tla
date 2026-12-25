---- MODULE Disk ----
\* A text is a number. The document never produces the same text twice, but another program can
\* write any earlier text again.
\* The model assumes that no other program writes between the last check and the replacement of the
\* file. The browser has no atomic compare and replace, so the code cannot close that gap.
\* It also assumes that a write during a save changes the size or the time of the file. A write of
\* the same size within one tick of the file's clock does not.
\* The save dialog empties the file that the user chooses, before the page gets it. The choice
\* covers the text before that, and what the page reads right after it. No page can prevent that a
\* crash or a refused write right after the dialog leaves the file empty.
EXTENDS Integers
CONSTANTS WithRival, MaxTexts, MaxWrites, MaxCrashes, MaxFaults, Replay, Mutant
VARIABLES
    files,    \* on disk: the text, and every text held so far
    memory,   \* the tab: the file of the document, its text, base, and writing
    link,     \* whether storage knows that the file belongs to this document: "known", "claimed"
              \* while the other document is locked, or "loose" when storage could not tell
    compact,  \* the next store writes a snapshot
    stored,   \* the record of the document in IndexedDB
    pages,    \* the texts whose pages IndexedDB holds
    rival,    \* another document: whether it has file 2 in storage, and whether a tab has it open
    works,    \* storage accepts transactions
    save,     \* the save in progress; "same" while the size and time are those that it read
    accepted, \* the text of the conflict that the user agreed to replace
    settled,  \* history: the texts of each file that the user saw or saved there
    theirs,   \* history: every text of other programs
    forgot,   \* history: storage failed to keep the intention of a save
    lost,     \* history: an unseen text was overwritten
    used,     \* counts texts, writes of other programs, crashes and faults to bound the model, and
              \* tells whether the first look at the file after an opening is still to come
    step      \* the last action and its file, only for a replay
history == <<settled, theirs, forgot, lost>>
storage == <<stored, pages, rival, works>>
data == <<files, memory, link, compact, storage, save, accepted, history, used>>

None == -1
Empty == -2 \* the text of an empty file, which nobody can lose
NoFile == 0
Files == {1, 2}
Idle == [at |-> "idle", file |-> 1, chosen |-> FALSE, claims |-> FALSE, blind |-> FALSE,
         copies |-> FALSE, text |-> None, seen |-> None, same |-> TRUE, base |-> None, outcome |-> "none"]
Fresh == [file |-> 1, text |-> 0, base |-> 0, writing |-> None]

Init ==
    /\ files = [f \in Files |-> [text |-> f - 1, held |-> {f - 1}]]
    /\ memory = Fresh
    /\ link = "known"
    /\ compact = FALSE
    /\ stored = Fresh
    /\ pages = {0}
    /\ rival = [owns |-> WithRival, open |-> FALSE]
    /\ works = TRUE
    /\ save = Idle
    /\ accepted = None
    /\ settled = {<<1, 0>>}
    /\ theirs = {0, 1}
    /\ forgot = FALSE
    /\ lost = FALSE
    /\ used = [texts |-> 1, writes |-> 0, crashes |-> 0, faults |-> 0, looks |-> FALSE]
    /\ step = <<"Init", 0>>

File == files[memory.file]
Used(m) == {m.text, m.base, m.writing} \ {None}
Written(f, text) == [files EXCEPT ![f] = [text |-> text, held |-> @.held \cup {text}]]
RivalBlocks == rival.owns /\ rival.open

----
\* document.ts: #identify finds out who has the file and then stores. The model Flush splits both.
\* A loose document waits for the lane, which a save has once it read the disk.
\* A snapshot deletes the pages that no version uses.
Unstored == memory # stored \/ link # "known" \/ compact
HasLane == save.at \in {"ready", "written"}
CanFlush == works /\ Unstored /\ (link = "loose" => ~HasLane)
FlushNow ==
    LET takes == link # "known" /\ memory.file = 2
        leaves == takes /\ link = "loose" /\ RivalBlocks
        m == IF leaves THEN [memory EXCEPT !.file = NoFile] ELSE memory
    IN /\ CanFlush
       /\ memory' = m /\ stored' = m
       /\ pages' = IF ~compact THEN pages \cup Used(m)
                   ELSE IF Mutant = "BaseKept" THEN {m.text} ELSE Used(m)
       /\ rival' = [rival EXCEPT !.owns = @ /\ (~takes \/ leaves \/ Mutant = "OneOwner")]
       /\ link' = "known" /\ compact' = FALSE
       /\ UNCHANGED <<files, works, save, accepted, history, used>>

\* The journal model covers how an edit becomes durable.
Edit(large) ==
    /\ used.texts < MaxTexts
    /\ used' = [used EXCEPT !.texts = @ + 1]
    /\ memory' = [memory EXCEPT !.text = used.texts + 1]
    /\ compact' = (compact \/ large)
    /\ UNCHANGED <<files, link, storage, save, accepted, history>>

ExternalText(f, text) ==
    /\ used.writes < MaxWrites
    /\ used' = [used EXCEPT !.writes = @ + 1, !.texts = IF text > @ THEN text ELSE @]
    /\ files' = Written(f, text)
    /\ theirs' = theirs \cup {text}
    /\ save' = IF save.at = "ready" /\ save.file = f THEN [save EXCEPT !.same = FALSE] ELSE save
    /\ UNCHANGED <<memory, link, compact, storage, accepted, settled, forgot, lost>>
External(f) == used.texts < MaxTexts /\ ExternalText(f, used.texts + 1)
\* Our own newest text, for example after a save that failed
Repeat(f) == files[f].text # memory.text /\ ExternalText(f, memory.text)

Fill ==
    /\ works /\ used.faults < MaxFaults
    /\ works' = FALSE
    /\ used' = [used EXCEPT !.faults = @ + 1]
    \* The next attempt looks for the other document again.
    /\ link' = IF link = "claimed" THEN "loose" ELSE link
    /\ UNCHANGED <<files, memory, compact, stored, pages, rival, save, accepted, history>>
Free ==
    /\ ~works
    /\ works' = TRUE
    /\ UNCHANGED <<files, memory, link, compact, stored, pages, rival, save, accepted, history, used>>

\* A claimed document cannot open.
RivalOpens ==
    /\ rival.owns /\ ~rival.open /\ ~save.claims /\ link # "claimed" /\ works
    /\ rival' = [rival EXCEPT !.open = TRUE]
    /\ UNCHANGED <<files, memory, link, compact, stored, pages, works, save, accepted, history, used>>
RivalCloses ==
    /\ RivalBlocks
    /\ rival' = [rival EXCEPT !.open = FALSE]
    /\ UNCHANGED <<files, memory, link, compact, stored, pages, works, save, accepted, history, used>>

----
CanSave == save.at = "idle" /\ (works => link = "known")
Start == [Idle EXCEPT !.at = "reading", !.file = memory.file, !.text = memory.text]
Save ==
    /\ CanSave /\ memory.file # NoFile
    /\ save' = Start
    /\ accepted' = None
    /\ UNCHANGED <<files, memory, link, compact, storage, history, used>>

\* The caller passes the conflict to the next save.
Accept ==
    /\ CanSave /\ memory.file # NoFile
    /\ save.outcome = "conflict"
    /\ accepted' = save.seen
    /\ save' = Start
    /\ UNCHANGED <<files, memory, link, compact, storage, history, used>>

\* saving.ts: write. The save continues also when storage cannot keep the intention.
Intend(m) ==
    /\ memory' = m
    /\ IF works /\ link = "known"
       THEN stored' = m /\ pages' = pages \cup Used(m) /\ UNCHANGED forgot
       ELSE forgot' = TRUE /\ UNCHANGED <<stored, pages>>

\* The browser's own step. The user can also choose the file that the document has.
Choose(f) ==
    /\ CanSave
    /\ accepted' = None
    /\ files' = Written(f, Empty)
    /\ save' = [Idle EXCEPT !.at = "chosen", !.file = f, !.chosen = TRUE, !.text = memory.text]
    /\ UNCHANGED <<memory, link, compact, storage, history, used>>

\* document.ts: #saveChosen, and saving.ts: replaceChosen. An open document keeps its file. The file gets only
\* a copy of the text if it is empty, and otherwise the save is refused.
Take ==
    LET f == save.file
        text == files[f].text
        taken == f = 2 /\ RivalBlocks /\ works /\ Mutant # "InUse"
        base == IF f = memory.file /\ text = Empty THEN Empty ELSE memory.base
    IN /\ save.at = "chosen" /\ ~used.looks
       /\ IF taken
          THEN /\ save' = IF text = Empty /\ Mutant # "NeverLeftEmpty"
                          THEN [save EXCEPT !.at = "ready", !.copies = TRUE, !.seen = text]
                          ELSE [Idle EXCEPT !.outcome = "inuse"]
               /\ UNCHANGED <<memory, stored, pages, forgot>>
          ELSE /\ save' = [save EXCEPT !.at = "ready", !.claims = works, !.blind = ~works,
                                       !.seen = text, !.base = base]
               /\ Intend([memory EXCEPT !.base = base, !.writing = save.text,
                                        !.file = IF Mutant = "FileRule" THEN f ELSE @])
       /\ UNCHANGED <<files, link, compact, rival, works, accepted, settled, theirs, lost, used>>

\* The save ends before storage knows it, so a crash can still forget the end.
Finish ==
    /\ memory' = [memory EXCEPT !.file = IF save.chosen THEN save.file ELSE @,
                                !.base = save.text, !.writing = None]
    /\ link' = IF ~save.chosen THEN link ELSE IF save.claims /\ works THEN "claimed" ELSE "loose"
    /\ save' = [Idle EXCEPT !.outcome = "written"]
    /\ accepted' = None

\* saving.ts: replaceOwn reads the file, finds out who has it, and then what it holds.
Read ==
    LET text == files[save.file].text
        known == text \in {memory.base, memory.writing}
        may == known \/ text \in {accepted, Empty} \/ Mutant = "NothingOverwritten"
        mine == memory.file = save.file \/ Mutant = "DecidesLast"
    IN /\ save.at = "reading" /\ ~used.looks /\ (works => link = "known")
       /\ UNCHANGED <<files, compact, rival, works, theirs, lost, used>>
       /\ \/ /\ ~mine
             /\ save' = [Idle EXCEPT !.outcome = "inuse"]
             /\ UNCHANGED <<memory, link, stored, pages, accepted, settled, forgot>>
          \/ /\ mine /\ text = save.text
             /\ Finish
             /\ settled' = settled \cup {<<save.file, text>>}
             /\ UNCHANGED <<stored, pages, forgot>>
          \/ /\ mine /\ text # save.text /\ ~may
             /\ save' = [Idle EXCEPT !.outcome = "conflict", !.seen = text]
             /\ settled' = settled \cup {<<save.file, text>>}
             /\ memory' = IF Mutant = "BaseRule" THEN [memory EXCEPT !.base = text]
                          ELSE [memory EXCEPT !.writing = None]
             /\ UNCHANGED <<link, stored, pages, accepted, forgot>>
          \/ /\ mine /\ text # save.text /\ may
             /\ save' = [save EXCEPT !.at = "ready", !.seen = text, !.same = TRUE,
                                     !.blind = link = "loose",
                                     !.base = IF known THEN text ELSE memory.base]
             /\ Intend([memory EXCEPT
                    !.base = IF Mutant = "BaseWasOnDisk" THEN save.text ELSE text,
                    !.writing = IF Mutant = "NoFalseConflict" THEN @ ELSE save.text])
             /\ UNCHANGED <<link, accepted, settled>>

\* saving.ts: write forgets the intention when the file did not change.
Forget ==
    memory' = IF save.copies THEN memory ELSE [memory EXCEPT !.base = save.base,
                             !.writing = IF Mutant = "FailedSaveForgotten" THEN @ ELSE None]

\* disk.ts: replaceFile compares the stamp and closes the stream
Replace ==
    LET target == files[save.file]
        consented == save.chosen /\ target.text = save.seen
    IN /\ save.at = "ready"
       /\ IF save.same \/ Mutant = "StampChecked"
          THEN /\ files' = Written(save.file, save.text)
               /\ lost' = (lost \/ (target.text # Empty /\ ~consented
                                     /\ <<save.file, target.text>> \notin settled))
               /\ settled' = settled \cup {<<save.file, save.text>>}
               /\ save' = [save EXCEPT !.at = "written"]
               /\ UNCHANGED memory
          ELSE /\ save' = IF Mutant = "SaveEnds" THEN save
                          ELSE IF save.chosen THEN [Idle EXCEPT !.outcome = "changed"]
                          ELSE [save EXCEPT !.at = "reading"]
               /\ Forget
               /\ UNCHANGED <<files, lost, settled>>
       /\ UNCHANGED <<link, compact, storage, accepted, theirs, forgot, used>>

\* The browser refuses to open the file for writing.
Refuse ==
    /\ save.at = "ready" /\ used.faults < MaxFaults
    /\ used' = [used EXCEPT !.faults = @ + 1]
    /\ save' = [Idle EXCEPT !.outcome = "denied"]
    /\ Forget
    /\ UNCHANGED <<files, link, compact, storage, accepted, history>>

Record ==
    /\ save.at = "written"
    /\ IF save.copies
       THEN save' = [Idle EXCEPT !.outcome = "copied"] /\ UNCHANGED <<memory, link, accepted>>
       ELSE Finish
    /\ UNCHANGED <<files, compact, storage, history, used>>

\* open.ts: load
Reopen ==
    /\ used.crashes < MaxCrashes /\ works
    /\ used' = [used EXCEPT !.crashes = @ + 1, !.looks = stored.file # NoFile]
    /\ save' = Idle /\ accepted' = None /\ link' = "known" /\ compact' = FALSE
    /\ memory' = stored
    /\ UNCHANGED <<files, storage, theirs, forgot, lost, settled>>

\* document.ts: #look, which has the lane before any save. After a crash nobody knows who wrote the
\* text of an interrupted save, so the model takes it as known until this look.
Look ==
    LET m == memory
        text == files[m.file].text
        known == text \in {m.base, m.writing}
    IN /\ used.looks
       /\ used' = [used EXCEPT !.looks = FALSE]
       /\ memory' = IF known \/ (text = Empty /\ Mutant # "TextKept")
                    THEN [m EXCEPT !.base = text, !.writing = None]
                    ELSE IF m.text = m.base \/ Mutant = "EditsKept"
                    THEN [m EXCEPT !.text = text, !.base = text, !.writing = None]
                    ELSE [m EXCEPT !.writing = None]
       /\ settled' = IF known \/ memory'.text = text
                     THEN settled \cup {<<m.file, text>>} ELSE settled
       /\ UNCHANGED <<files, link, compact, storage, save, accepted, theirs, forgot, lost>>

\* The code stores and reads at once. A replay must not choose another step before that.
Quiet == Replay => ~CanFlush /\ ~used.looks /\ save.at \notin {"chosen", "reading"}
Named(name, f) == step' = IF Replay THEN <<name, f>> ELSE step
Next ==
    \/ FlushNow /\ Named("Flush", 0)
    \/ Look /\ Named("Look", 0)
    \/ (Replay => ~CanFlush) /\ Read /\ Named("Read", 0)
    \/ (Replay => ~CanFlush) /\ Take /\ Named("Take", 0)
    \/ /\ Quiet
       /\ \/ Edit(FALSE) /\ Named("Edit", 0)
          \/ Edit(TRUE) /\ Named("EditLarge", 0)
          \/ Fill /\ Named("Fill", 0)
          \/ Free /\ Named("Free", 0)
          \/ RivalOpens /\ Named("RivalOpens", 0)
          \/ RivalCloses /\ Named("RivalCloses", 0)
          \/ Save /\ Named("Save", 0)
          \/ Accept /\ Named("Accept", 0)
          \/ Replace /\ Named("Replace", 0)
          \/ Refuse /\ Named("Refuse", 0)
          \/ Record /\ Named("Record", 0)
          \/ Reopen /\ Named("Reopen", 0)
          \/ \E f \in Files :
              \/ External(f) /\ Named("External", f)
              \/ Repeat(f) /\ Named("Repeat", f)
              \/ Choose(f) /\ Named("Choose", f)
Spec == Init /\ [][Next]_data /\ WF_data(Look) /\ WF_data(FlushNow) /\ WF_data(Take) /\ WF_data(Read)
        /\ WF_data(Replace) /\ WF_data(Record)

----
\* A text of another program is never overwritten before the user saw it or chose its file.
NothingOverwritten == ~lost
\* The same rule, broken by an external write after the content check.
StampChecked == NothingOverwritten
\* The same rule, broken by a save that failed and that the document still takes for its own.
FailedSaveForgotten == NothingOverwritten
\* A conflict shows a text of another program, unless storage failed during a save.
NoFalseConflict == save.outcome = "conflict" /\ ~forgot => save.seen \in theirs
\* The base is always a version that the file of the document had.
BaseWasOnDisk ==
    \A m \in {memory, stored} : m.file # NoFile => m.base \in files[m.file].held
\* Storage always holds the whole text of the base.
BaseKept == stored.base \in pages /\ stored.text \in pages
\* In storage a file has one document.
OneOwner == ~(stored.file = 2 /\ rival.owns)
\* A save leaves the file of a document that a tab has open, unless storage could not tell.
InUse ==
    save.at \in {"ready", "written"} /\ save.file = 2 /\ ~save.blind /\ RivalBlocks => save.copies
\* The same rule, broken by a save that does not look again after it found out who has the file.
DecidesLast == InUse
\* A refused save never leaves the file that the dialog emptied without a text.
NeverLeftEmpty == save.outcome = "inuse" => files[2].text # Empty
\* A look at the disk never replaces the text of a document with that of an empty file.
TextKept == [][Look /\ files[memory.file].text = Empty => memory'.text = memory.text]_data
\* A look never replaces a text that has edits.
EditsKept == [][Look /\ memory.text # memory.base => memory'.text = memory.text]_data
\* The base changes only on open, on a look, on a save that found or wrote it, on an accepted conflict, or when
\* the file is empty. A save that fails gives the earlier base back.
BaseRule ==
    [][memory'.base # memory.base =>
        \/ Reopen \/ Look
        \/ Record /\ memory'.base = save.text
        \/ (Replace \/ Refuse) /\ memory'.base = save.base
        \/ Take /\ memory'.base = Empty /\ files[memory.file].text = Empty
        \/ Read /\ memory'.base = files[save.file].text
                /\ memory'.base \in {memory.writing, accepted, save.text, Empty}]_data
\* The document moves to another file only after a save wrote its text there.
FileRule ==
    [][memory'.file # memory.file =>
        \/ Reopen
        \/ memory'.file = NoFile
        \/ Record /\ save.text \in files[memory'.file].held]_data
\* Each save ends.
SaveEnds == (save.at # "idle") ~> (save.at = "idle")
====
