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
\* With choices, the user also comes back to the page, settles conflicts, gives up edits and saves
\* copies. A copy to file 2 changes nothing in the document, so one file is enough for that.
\* The model does not cover these, and tests/documents does:
\* - What a file that is gone does to a save, an edit or storage. The model has only the news about
\*   it: a look that failed, and what the disk told before that look ends.
\* - A write that ends after its limit and replaces the file late, and a download.
\* - The parts of a look that finds a text. It reads outside the lane, twice if the file is empty and
\*   nothing is edited, and then compares the size and time of the file in the lane. Only the last
\*   read counts, so here it is one step.
\* - The parts of a choice. The code edits the text first and settles the conflict when it has the
\*   lane, so a save can come between. Here both are one step, and only while no save runs.
\* - Choices together with two files, another document, or a fault, except in the replay.
EXTENDS Integers
CONSTANTS Files, WithRival, WithChoices, WithFailures, MaxTexts, MaxWrites, MaxCrashes, MaxFaults, Replay,
          Mutant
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
    shown,    \* the text of another program that the document shows as a conflict
    settled,  \* history: the texts of each file that the user saw or saved there
    theirs,   \* history: every text of other programs
    forgot,   \* history: storage did not keep the intention of a write to the file
    lost,     \* history: an unseen text was overwritten
    used,     \* counts texts, writes of other programs, crashes and faults to bound the model, and
              \* tells whether a look at the file is still to come
    news,     \* whether a failed look waits for the lane, whether the disk told more meanwhile, whether
              \* the document says that the file is gone, and history: whether the disk told that last
    step      \* the last action and its file, only for a replay
history == <<settled, theirs, forgot, lost>>
storage == <<stored, pages, rival, works>>
data == <<files, memory, link, compact, storage, save, shown, history, used, news>>
\* Values that no action reads make many copies of one state, so a configuration can leave out those
\* that its rules do not read either. The first view leaves out the pages and the earlier texts of a file, the second
\* one the other history, and both how a save ended.
lasting == [save EXCEPT !.outcome = "none"]
ForTexts == <<[f \in Files |-> files[f].text], memory, link, compact, stored, rival, works, lasting,
              shown, history, used, news>>
ForBase == <<files, memory, link, compact, storage, lasting, shown, used, news>>

None == -1
Empty == -2 \* the text of an empty file, which nobody can lose
NoFile == 0
Idle == [at |-> "idle", file |-> 1, chosen |-> FALSE, claims |-> FALSE, blind |-> FALSE,
         copies |-> FALSE, looks |-> FALSE, text |-> None, seen |-> None, same |-> TRUE, base |-> None,
         writing |-> None, outcome |-> "none"]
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
    /\ shown = None
    /\ settled = {<<1, 0>>}
    /\ theirs = {0, 1}
    /\ forgot = FALSE
    /\ lost = FALSE
    /\ used = [texts |-> 1, writes |-> 0, crashes |-> 0, faults |-> 0, looks |-> FALSE]
    /\ news = [waits |-> FALSE, old |-> FALSE, gone |-> FALSE, last |-> FALSE]
    /\ step = <<"Init", 0>>

File == files[memory.file]
Used(m) == {m.text, m.base, m.writing} \ {None}
Written(f, text) == [files EXCEPT ![f] = [text |-> text, held |-> @.held \cup {text}]]
RivalBlocks == rival.owns /\ rival.open
\* A replay lets the look come first, because the code reads at once.
Looked == Replay => ~used.looks

----
\* document.ts: #identify finds out who has the file and then stores. The model Flush splits both.
\* A loose document waits for the lane, which a save has once it read the disk.
\* A snapshot deletes the pages that no version uses.
Unstored == memory # stored \/ link # "known" \/ compact
HasLane == save.at \in {"ready", "written"} /\ ~save.looks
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
       /\ shown' = IF leaves THEN None ELSE shown
       /\ used' = [used EXCEPT !.looks = @ /\ ~leaves]
       /\ UNCHANGED <<files, works, save, history>>

\* The journal model covers how an edit becomes durable.
Edit(large) ==
    /\ used.texts < MaxTexts
    /\ used' = [used EXCEPT !.texts = @ + 1]
    /\ memory' = [memory EXCEPT !.text = used.texts + 1]
    /\ compact' = (compact \/ large)
    /\ UNCHANGED <<files, link, storage, save, shown, history>>

ExternalText(f, text) ==
    /\ used.writes < MaxWrites
    /\ used' = [used EXCEPT !.writes = @ + 1, !.texts = IF text > @ THEN text ELSE @]
    /\ files' = Written(f, text)
    /\ theirs' = theirs \cup {text}
    /\ save' = IF save.at = "ready" /\ save.file = f THEN [save EXCEPT !.same = FALSE] ELSE save
    /\ UNCHANGED <<memory, link, compact, storage, shown, settled, forgot, lost>>
External(f) == used.texts < MaxTexts /\ ExternalText(f, used.texts + 1)
\* Our own newest text, for example after a save that failed
Repeat(f) == files[f].text # memory.text /\ ExternalText(f, memory.text)

Fill ==
    /\ works /\ used.faults < MaxFaults
    /\ works' = FALSE
    /\ used' = [used EXCEPT !.faults = @ + 1]
    \* The next attempt looks for the other document again.
    /\ link' = IF link = "claimed" THEN "loose" ELSE link
    /\ UNCHANGED <<files, memory, compact, stored, pages, rival, save, shown, history>>
Free ==
    /\ ~works
    /\ works' = TRUE
    /\ UNCHANGED <<files, memory, link, compact, stored, pages, rival, save, shown, history, used>>

\* A claimed document cannot open.
RivalOpens ==
    /\ rival.owns /\ ~rival.open /\ ~save.claims /\ link # "claimed" /\ works
    /\ rival' = [rival EXCEPT !.open = TRUE]
    /\ UNCHANGED <<files, memory, link, compact, stored, pages, works, save, shown, history, used>>
RivalCloses ==
    /\ RivalBlocks
    /\ rival' = [rival EXCEPT !.open = FALSE]
    /\ UNCHANGED <<files, memory, link, compact, stored, pages, works, save, shown, history, used>>

----
CanSave == save.at = "idle" /\ (works => link = "known")
Start == [Idle EXCEPT !.at = "reading", !.file = memory.file, !.text = memory.text]
Save ==
    /\ CanSave /\ memory.file # NoFile
    /\ save' = Start
    /\ UNCHANGED <<files, memory, link, compact, storage, shown, history, used>>

\* document.ts: resolve. The user goes on from the version of the conflict, with the own text or
\* with that of the conflict. Without a conflict, the user gives up the edits.
Resolved(text, base) ==
    /\ save.at = "idle" /\ Looked
    /\ memory' = [memory EXCEPT !.text = text, !.base = base]
    /\ UNCHANGED <<files, link, compact, storage, save, theirs, forgot, lost, used>>
KeepMine ==
    /\ shown # None
    /\ Resolved(memory.text, IF Mutant = "MineCounts" THEN memory.base
                             ELSE IF Mutant = "OnlyShown" THEN File.text ELSE shown)
    /\ settled' = settled \cup {<<memory.file, shown>>}
    /\ shown' = None
TakeTheirs ==
    /\ shown # None
    /\ Resolved(shown, shown)
    /\ settled' = settled \cup {<<memory.file, shown>>}
    /\ shown' = None
Discard ==
    /\ memory.text # memory.base
    /\ Resolved(memory.base, memory.base)
    /\ UNCHANGED <<shown, settled>>

\* saving.ts: write. The save continues also when storage cannot keep the intention.
Intend(m) ==
    /\ memory' = m
    /\ IF works /\ link = "known"
       THEN stored' = m /\ pages' = pages \cup Used(m) /\ UNCHANGED forgot
       ELSE forgot' = TRUE /\ UNCHANGED <<stored, pages>>

\* The browser's own step. The user can also choose the file that the document has.
Choose(f) ==
    /\ CanSave
    /\ files' = Written(f, Empty)
    /\ save' = [Idle EXCEPT !.at = "chosen", !.file = f, !.chosen = TRUE, !.text = memory.text]
    /\ UNCHANGED <<memory, link, compact, storage, shown, history, used>>

\* document.ts: saveCopy. The document keeps its file, and looks at it after the copy. Storage gets
\* no intention, so after a crash a copy over the own file can count as the text of another program.
Copy(f) ==
    /\ CanSave
    /\ files' = Written(f, Empty)
    /\ save' = [Idle EXCEPT !.at = "ready", !.file = f, !.chosen = TRUE, !.copies = TRUE,
                            !.looks = TRUE, !.text = memory.text, !.seen = Empty]
    /\ forgot' = (forgot \/ f \in {memory.file, stored.file})
    /\ UNCHANGED <<memory, link, compact, storage, shown, settled, theirs, lost, used>>

\* document.ts: #saveChosen, and saving.ts: replaceChosen. An open document keeps its file. The file gets only
\* a copy of the text if it is empty, and otherwise the save is refused.
Take ==
    LET f == save.file
        text == files[f].text
        taken == f = 2 /\ RivalBlocks /\ works /\ Mutant # "InUse"
        base == IF f = memory.file /\ text = Empty THEN Empty ELSE memory.base
    IN /\ save.at = "chosen" /\ Looked
       /\ IF taken
          THEN /\ save' = IF text = Empty /\ Mutant # "NeverLeftEmpty"
                          THEN [save EXCEPT !.at = "ready", !.copies = TRUE, !.seen = text]
                          ELSE [Idle EXCEPT !.outcome = "inuse"]
               /\ UNCHANGED <<memory, stored, pages, forgot>>
          ELSE /\ save' = [save EXCEPT !.at = "ready", !.claims = works, !.blind = ~works,
                                       !.seen = text, !.base = base, !.writing = memory.writing]
               /\ Intend([memory EXCEPT !.base = base, !.writing = save.text,
                                        !.file = IF Mutant = "FileRule" THEN f ELSE @])
       /\ UNCHANGED <<files, link, compact, rival, works, shown, settled, theirs, lost, used>>

\* The save ends before storage knows it, so a crash can still forget the end.
Finish ==
    /\ memory' = [memory EXCEPT !.file = IF save.chosen THEN save.file ELSE @,
                                !.base = save.text, !.writing = None]
    /\ link' = IF ~save.chosen THEN link ELSE IF save.claims /\ works THEN "claimed" ELSE "loose"
    /\ save' = [Idle EXCEPT !.outcome = "written"]
    /\ shown' = None

\* saving.ts: replaceOwn reads the file, finds out who has it, and then what it holds.
Read ==
    LET text == files[save.file].text
        known == text \in {memory.base, memory.writing}
        may == known \/ text = Empty \/ Mutant = "NothingOverwritten"
        mine == memory.file = save.file \/ Mutant = "DecidesLast"
        follows == ~may /\ memory.text = memory.base
    IN /\ save.at = "reading" /\ Looked /\ (works => link = "known")
       /\ UNCHANGED <<files, compact, rival, works, theirs, lost, used>>
       /\ \/ /\ ~mine
             /\ save' = [Idle EXCEPT !.outcome = "inuse"]
             /\ UNCHANGED <<memory, link, stored, pages, shown, settled, forgot>>
          \/ /\ mine /\ text = save.text
             /\ Finish
             /\ settled' = settled \cup {<<save.file, text>>}
             /\ UNCHANGED <<stored, pages, forgot>>
          \* Without edits, the document takes the newer text, as a look does.
          \/ /\ mine /\ text # save.text /\ follows
             /\ memory' = [memory EXCEPT !.text = text, !.base = text, !.writing = None]
             /\ save' = [Idle EXCEPT !.outcome = "written"]
             /\ shown' = None
             /\ settled' = settled \cup {<<save.file, text>>}
             /\ UNCHANGED <<link, stored, pages, forgot>>
          \/ /\ mine /\ text # save.text /\ ~may /\ ~follows
             /\ save' = [Idle EXCEPT !.outcome = "conflict", !.seen = text]
             /\ shown' = IF text = memory.text THEN None ELSE text
             /\ memory' = IF Mutant = "BaseRule" THEN [memory EXCEPT !.base = text]
                          ELSE [memory EXCEPT !.writing = None]
             /\ UNCHANGED <<link, stored, pages, settled, forgot>>
          \/ /\ mine /\ text # save.text /\ may
             /\ save' = [save EXCEPT !.at = "ready", !.seen = text, !.same = TRUE,
                                     !.blind = link = "loose",
                                     !.base = IF known THEN text ELSE memory.base]
             /\ Intend([memory EXCEPT
                    !.base = IF Mutant = "BaseWasOnDisk" THEN save.text ELSE text,
                    !.writing = IF Mutant = "NoFalseConflict" THEN @ ELSE save.text])
             /\ shown' = None
             /\ settled' = IF used.crashes > 0 /\ text = memory.writing
                           THEN settled \cup {<<save.file, text>>} ELSE settled
             /\ UNCHANGED link

\* saving.ts: write forgets the intention when the file did not change.
Forget ==
    memory' = IF save.copies THEN memory ELSE [memory EXCEPT !.base = save.base,
                             !.writing = IF Mutant = "FailedSaveForgotten" THEN @ ELSE save.writing]

\* document.ts: saveCopy looks at the file of the document at the end, however it ends.
LooksAfterCopy == [used EXCEPT !.looks = @ \/ (save.looks /\ memory.file # NoFile)]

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
               /\ UNCHANGED <<memory, used>>
          ELSE /\ save' = IF Mutant = "SaveEnds" THEN save
                          ELSE IF save.chosen THEN [Idle EXCEPT !.outcome = "changed"]
                          ELSE [save EXCEPT !.at = "reading"]
               /\ Forget
               /\ used' = LooksAfterCopy
               /\ UNCHANGED <<files, lost, settled>>
       /\ UNCHANGED <<link, compact, storage, shown, theirs, forgot>>

\* The browser refuses to open the file for writing.
Refuse ==
    /\ save.at = "ready" /\ used.faults < MaxFaults
    /\ used' = [LooksAfterCopy EXCEPT !.faults = @ + 1]
    /\ save' = [Idle EXCEPT !.outcome = "denied"]
    /\ Forget
    /\ UNCHANGED <<files, link, compact, storage, shown, history>>

Record ==
    /\ save.at = "written"
    /\ IF save.copies
       THEN save' = [Idle EXCEPT !.outcome = "copied"] /\ UNCHANGED <<memory, link, shown>>
       ELSE Finish
    /\ used' = LooksAfterCopy
    /\ UNCHANGED <<files, compact, storage, history>>

\* open.ts: load
Reopen ==
    /\ used.crashes < MaxCrashes /\ works
    /\ used' = [used EXCEPT !.crashes = @ + 1, !.looks = stored.file # NoFile]
    /\ save' = Idle /\ shown' = None /\ link' = "known" /\ compact' = FALSE
    /\ memory' = stored
    /\ UNCHANGED <<files, storage, theirs, forgot, lost, settled>>

\* document.ts: look, when the user comes back to the page. A look that finds nothing new changes
\* nothing, so the model leaves it out.
Return ==
    /\ save.at = "idle" /\ ~used.looks /\ memory.file # NoFile
    /\ File.text # IF shown = None THEN memory.base ELSE shown
    /\ used' = [used EXCEPT !.looks = TRUE]
    /\ UNCHANGED <<files, memory, link, compact, storage, save, shown, history>>

\* document.ts: #look. A save can have the lane before it. After a crash nobody knows who wrote the
\* text of an interrupted save, so the model takes it as known until this look or a save.
Look ==
    LET m == memory
        text == files[m.file].text
        known == text \in {m.base, m.writing} \/ (text = Empty /\ Mutant # "TextKept")
        takes == m.text \in {m.base, text} \/ Mutant = "EditsKept"
    IN /\ used.looks /\ ~HasLane
       /\ used' = [used EXCEPT !.looks = FALSE]
       /\ memory' = IF known THEN [m EXCEPT !.base = text, !.writing = None]
                    ELSE IF takes THEN [m EXCEPT !.text = text, !.base = text, !.writing = None]
                    ELSE [m EXCEPT !.writing = None]
       /\ shown' = IF known \/ takes THEN None ELSE text
       /\ settled' = IF known \/ takes THEN settled \cup {<<m.file, text>>} ELSE settled
       /\ UNCHANGED <<files, link, compact, storage, save, theirs, forgot, lost>>

\* saving.ts: giveUp. The browser first has to ask the user, or the disk does not answer.
Skip ==
    /\ used.looks
    /\ used' = [used EXCEPT !.looks = FALSE]
    /\ UNCHANGED <<files, memory, link, compact, storage, save, shown, history>>

\* document.ts: #look finds no file, and waits for the lane to say so.
Miss ==
    /\ WithFailures /\ used.faults < MaxFaults /\ ~news.waits
    /\ used' = [used EXCEPT !.faults = @ + 1, !.looks = FALSE]
    /\ news' = [news EXCEPT !.waits = TRUE, !.old = FALSE, !.last = TRUE]
    /\ UNCHANGED <<files, memory, link, compact, storage, save, shown, history, step>>
\* The end of that look, which goes again if the disk told something meanwhile.
TellMissing ==
    LET again == news.old /\ Mutant # "LastNewsCounts"
    IN /\ news.waits /\ ~HasLane
       /\ used' = [used EXCEPT !.looks = @ \/ again]
       /\ news' = [news EXCEPT !.waits = FALSE, !.old = FALSE, !.gone = @ \/ ~again]
       /\ UNCHANGED <<files, memory, link, compact, storage, save, shown, history, step>>

\* The code stores and reads at once. A replay must not choose another step before that.
Quiet == Replay => ~CanFlush /\ ~used.looks /\ save.at \notin {"chosen", "reading"}
\* keeper.ts: news. In these steps the disk tells what the file of the document holds.
Tells(name) == name \in {"Look", "Read"} \/ (name = "Record" /\ ~save.copies)
Named(name, f) ==
    /\ step' = IF Replay THEN <<name, f>> ELSE step
    /\ news' = IF WithFailures /\ Tells(name)
               THEN [news EXCEPT !.old = news.waits, !.gone = FALSE, !.last = FALSE]
               ELSE news
Next ==
    \/ FlushNow /\ Named("Flush", 0)
    \/ Look /\ Named("Look", 0)
    \/ ~Replay /\ Skip /\ Named("Skip", 0)
    \/ Miss
    \/ TellMissing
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
          \/ Replace /\ Named("Replace", 0)
          \/ Refuse /\ Named("Refuse", 0)
          \/ Record /\ Named("Record", 0)
          \/ Reopen /\ Named("Reopen", 0)
          \/ \E f \in Files :
              \/ External(f) /\ Named("External", f)
              \/ Repeat(f) /\ Named("Repeat", f)
              \/ Choose(f) /\ Named("Choose", f)
    \/ /\ Quiet /\ WithChoices
       /\ \/ Return /\ Named("Return", 0)
          \/ KeepMine /\ Named("KeepMine", 0)
          \/ TakeTheirs /\ Named("TakeTheirs", 0)
          \/ Discard /\ Named("Discard", 0)
          \/ \E f \in Files : Copy(f) /\ Named("Copy", f)
Spec == Init /\ [][Next]_data
        /\ WF_data(Look /\ Named("Look", 0)) /\ WF_data(FlushNow /\ Named("Flush", 0))
        /\ WF_data(Take /\ Named("Take", 0)) /\ WF_data(Read /\ Named("Read", 0))
        /\ WF_data(Replace /\ Named("Replace", 0)) /\ WF_data(Record /\ Named("Record", 0))

----
\* A text of another program is never overwritten before the user saw it or chose its file.
NothingOverwritten == ~lost
\* The same rule, broken by an external write after the content check.
StampChecked == NothingOverwritten
\* The same rule, broken by a save that failed and that the document still takes for its own.
FailedSaveForgotten == NothingOverwritten
\* The same rule, broken by a choice that covers a version later than the one that the user saw.
OnlyShown == NothingOverwritten
\* After the user keeps the own text, only another write makes a new conflict.
MineCounts == [][KeepMine /\ File.text = shown => memory'.base = shown]_data
\* A conflict shows a text of another program, unless storage does not know of an own write.
NoFalseConflict == shown # None /\ ~forgot => shown \in theirs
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
\* The cheap part of these two rules comes first, because TLC checks them at each step.
\* A look at the disk never replaces the text of a document with that of an empty file.
TextKept == [][memory'.text # memory.text => ~(Look /\ files[memory.file].text = Empty)]_data
\* The document calls its file gone only if the disk told nothing else since.
LastNewsCounts == news.gone => news.last
\* Neither a look nor a save replaces a text that has edits.
EditsKept ==
    [][memory.text # memory.base /\ memory'.text # memory.text => ~(Look \/ Read)]_data
\* The base changes only on open, on a look, on a save that found or wrote it, when the user settles
\* a conflict, or when the file is empty. A save that fails gives the earlier base back.
BaseRule ==
    [][memory'.base # memory.base =>
        \/ Reopen \/ Look
        \/ (KeepMine \/ TakeTheirs) /\ memory'.base = shown
        \/ Record /\ memory'.base = save.text
        \/ (Replace \/ Refuse) /\ memory'.base = save.base
        \/ Take /\ memory'.base = Empty /\ files[memory.file].text = Empty
        \/ Read /\ memory'.base = files[save.file].text
                /\ \/ memory'.base \in {memory.writing, save.text, Empty}
                   \/ memory.text = memory.base]_data
\* The document moves to another file only after a save wrote its text there.
FileRule ==
    [][memory'.file # memory.file =>
        \/ Reopen
        \/ memory'.file = NoFile
        \/ Record /\ save.text \in files[memory'.file].held]_data
\* Each save ends.
SaveEnds == (save.at # "idle") ~> (save.at = "idle")
====
