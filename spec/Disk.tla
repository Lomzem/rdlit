---- MODULE Disk ----
\* A text is a number: the document and other programs never produce the same text.
\* The model assumes that no other program writes between the last check and the replacement of the
\* file. The browser has no atomic compare and replace, so the code cannot close that gap.
\* It also assumes that a write during a save changes the size or the time of the file. A write of
\* the same size within one tick of the file's clock does not.
EXTENDS Integers
CONSTANTS MaxTexts, MaxCrashes, Replay, Mutant
VARIABLES
    file,     \* on disk: the text, and a stamp for the size and time
    memory,   \* the tab: text, base, writing, and whether the text has edits
    stored,   \* the same record in IndexedDB
    pages,    \* the texts whose pages IndexedDB holds
    save,     \* the save in progress
    accepted, \* the text of the conflict that the user agreed to replace
    foreign,  \* history: texts of other programs that the user has not seen
    theirs,   \* history: every text of other programs
    forgot,   \* history: storage failed to keep the intention of a save
    lost,     \* history: an unseen text was overwritten
    held,     \* history: every text that the file ever had
    used,     \* counts texts and crashes to bound the model
    step      \* the last action and its text, only for a replay
data == <<file, memory, stored, pages, save, accepted, foreign, theirs, forgot, lost, held, used>>

None == -1
Idle == [at |-> "idle", text |-> None, seen |-> None, stamp |-> None, outcome |-> "none"]
Fresh == [text |-> 0, base |-> 0, writing |-> None]

Init ==
    /\ file = [text |-> 0, stamp |-> 0]
    /\ memory = Fresh
    /\ stored = Fresh
    /\ pages = {0}
    /\ save = Idle
    /\ accepted = None
    /\ foreign = {}
    /\ theirs = {0}
    /\ forgot = FALSE
    /\ lost = FALSE
    /\ held = {0}
    /\ used = [texts |-> 0, crashes |-> 0]
    /\ step = "Init"

Edited == memory.text # memory.base
Used(m) == {m.text, m.base, m.writing} \ {None}

\* journal.ts: store. A snapshot deletes the pages that no version uses.
Store(m, prune) ==
    /\ stored' = m
    /\ pages' = IF prune
                THEN IF Mutant = "BaseKept" THEN {m.text} ELSE Used(m)
                ELSE pages \cup Used(m)

\* The journal model covers how an edit becomes durable.
Edit ==
    /\ used.texts < MaxTexts
    /\ used' = [used EXCEPT !.texts = @ + 1]
    /\ memory' = [memory EXCEPT !.text = used.texts + 1]
    /\ \E prune \in (IF Replay THEN {FALSE} ELSE BOOLEAN) : Store(memory', prune)
    /\ UNCHANGED <<file, save, accepted, foreign, theirs, forgot, lost, held>>

External ==
    /\ used.texts < MaxTexts
    /\ used' = [used EXCEPT !.texts = @ + 1]
    /\ file' = [text |-> used.texts + 1, stamp |-> file.stamp + 1]
    /\ foreign' = foreign \cup {used.texts + 1}
    /\ theirs' = theirs \cup {used.texts + 1}
    /\ held' = held \cup {used.texts + 1}
    /\ UNCHANGED <<memory, stored, pages, save, accepted, forgot, lost>>

\* document.ts: #save captures the text
Save ==
    /\ save.at = "idle"
    /\ save' = [Idle EXCEPT !.at = "reading", !.text = memory.text]
    /\ accepted' = None
    /\ UNCHANGED <<file, memory, stored, pages, foreign, theirs, forgot, lost, held, used>>

Finish(outcome) ==
    /\ memory' = [memory EXCEPT !.base = save.text, !.writing = None]
    /\ Store(memory', FALSE)
    /\ save' = [Idle EXCEPT !.outcome = outcome]
    /\ accepted' = None

\* document.ts: #write reads the file and finds what it holds. Storage can fail to keep the
\* intention, and the save continues.
Read ==
    LET known == file.text \in {memory.base, memory.writing}
        may == known \/ file.text = accepted \/ Mutant = "NothingOverwritten"
    IN /\ save.at = "reading"
       /\ UNCHANGED <<file, theirs, lost, held, used>>
       /\ \/ /\ file.text = save.text
             /\ Finish("written")
             /\ UNCHANGED <<foreign, forgot>>
          \/ /\ file.text # save.text /\ ~may
             /\ save' = [Idle EXCEPT !.outcome = "conflict", !.seen = file.text]
             /\ foreign' = foreign \ {file.text}
             /\ memory' = IF Mutant = "BaseRule" THEN [memory EXCEPT !.base = file.text] ELSE memory
             /\ UNCHANGED <<stored, pages, accepted, forgot>>
          \/ /\ file.text # save.text /\ may
             /\ save' = [save EXCEPT !.at = "ready", !.seen = file.text, !.stamp = file.stamp]
             /\ memory' = [memory EXCEPT
                    !.base = IF Mutant = "BaseWasOnDisk" THEN save.text ELSE file.text,
                    !.writing = IF Mutant = "NoFalseConflict" THEN @ ELSE save.text]
             /\ \/ Store(memory', FALSE) /\ UNCHANGED forgot
                \/ ~Replay /\ UNCHANGED <<stored, pages>> /\ forgot' = TRUE
             /\ UNCHANGED <<accepted, foreign>>

\* disk.ts: replaceFile compares the stamp and closes the stream
Replace ==
    /\ save.at = "ready"
    /\ IF file.stamp = save.stamp \/ Mutant = "StampChecked"
       THEN /\ file' = [text |-> save.text, stamp |-> file.stamp + 1]
            /\ held' = held \cup {save.text}
            /\ lost' = (lost \/ file.text \in foreign)
            /\ save' = [save EXCEPT !.at = "written"]
       ELSE /\ save' = [save EXCEPT !.at = IF Mutant = "SaveEnds" THEN @ ELSE "reading"]
            /\ UNCHANGED <<file, held, lost>>
    /\ UNCHANGED <<memory, stored, pages, accepted, foreign, theirs, forgot, used>>

Record ==
    /\ save.at = "written"
    /\ Finish("written")
    /\ UNCHANGED <<file, foreign, theirs, forgot, lost, held, used>>

\* The caller passes the conflict to the next save.
Accept ==
    /\ save.at = "idle" /\ save.outcome = "conflict"
    /\ accepted' = save.seen
    /\ save' = [Idle EXCEPT !.at = "reading", !.text = memory.text]
    /\ UNCHANGED <<file, memory, stored, pages, foreign, theirs, forgot, lost, held, used>>

\* open.ts: load, then refresh
Reopen ==
    LET m == stored
        text == file.text
    IN /\ used.crashes < MaxCrashes
       /\ used' = [used EXCEPT !.crashes = @ + 1]
       /\ save' = Idle /\ accepted' = None
       /\ memory' = IF text \in {m.base, m.writing}
                    THEN [m EXCEPT !.base = text, !.writing = None]
                    ELSE IF m.text = m.base \/ Mutant = "EditsKept"
                    THEN [text |-> text, base |-> text, writing |-> None]
                    ELSE m
       /\ foreign' = IF memory'.text = text THEN foreign \ {text} ELSE foreign
       /\ Store(memory', FALSE)
       /\ UNCHANGED <<file, theirs, forgot, lost, held>>

\* A replay cannot stop between a save's start and its first read.
Quiet == Replay => save.at # "reading"
Named(name) == step' = IF Replay THEN name ELSE step
Next ==
    \/ Quiet /\ Edit /\ Named("Edit")
    \/ Quiet /\ External /\ Named("External")
    \/ Save /\ Named("Save")
    \/ Read /\ Named("Read")
    \/ Replace /\ Named("Replace")
    \/ Record /\ Named("Record")
    \/ Accept /\ Named("Accept")
    \/ Quiet /\ Reopen /\ Named("Reopen")
Spec == Init /\ [][Next]_data /\ WF_data(Read) /\ WF_data(Replace) /\ WF_data(Record)

----
\* A text of another program is never overwritten before the user saw it.
NothingOverwritten == ~lost
\* The same rule, broken by an external write after the content check.
StampChecked == NothingOverwritten
\* A conflict shows a text of another program, unless storage failed during a save.
NoFalseConflict == save.outcome = "conflict" /\ ~forgot => save.seen \in theirs
\* The base is always a version that the file on disk had.
BaseWasOnDisk == memory.base \in held /\ stored.base \in held
\* Storage always holds the whole text of the base.
BaseKept == stored.base \in pages /\ stored.text \in pages
\* Opening again never replaces a text that has edits.
EditsKept == [][Reopen /\ stored.text # stored.base => memory'.text = stored.text]_data
\* The base changes only on open, on a save that found or wrote it, or on an accepted conflict.
BaseRule ==
    [][memory'.base # memory.base =>
        \/ Reopen
        \/ Record /\ memory'.base = save.text
        \/ Read /\ memory'.base = file.text
                /\ file.text \in {memory.writing, accepted, save.text}]_data
\* Each save ends.
SaveEnds == (save.at # "idle") ~> (save.at = "idle")
====
