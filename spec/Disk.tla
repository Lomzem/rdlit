---- MODULE Disk ----
\* A text is a number: the document and other programs never produce the same text.
\* The model assumes that no other program writes between the last check and the replacement of the
\* file. The browser has no atomic compare and replace, so the code cannot close that gap.
\* It also assumes that a write during a save changes the size or the time of the file. A write of
\* the same size within one tick of the file's clock does not.
\* When the user chooses a file, the choice covers the text that the file holds then.
EXTENDS Integers
CONSTANTS MaxTexts, MaxCrashes, Replay, Mutant
VARIABLES
    files,    \* on disk: the text, and every text held so far
    memory,   \* the tab: the file of the document, its text, base, and writing
    stored,   \* the same record in IndexedDB
    pages,    \* the texts whose pages IndexedDB holds
    save,     \* the save in progress; "same" while the size and time are those that it read
    accepted, \* the text of the conflict that the user agreed to replace
    foreign,  \* history: texts of other programs that the user has not seen
    theirs,   \* history: every text of other programs
    forgot,   \* history: storage failed to keep the intention of a save
    lost,     \* history: an unseen text was overwritten
    used,     \* counts texts and crashes to bound the model
    step      \* the last action and its file, only for a replay
data == <<files, memory, stored, pages, save, accepted, foreign, theirs, forgot, lost, used>>

None == -1
Files == {1, 2}
Idle == [at |-> "idle", file |-> 1, chosen |-> FALSE, text |-> None, seen |-> None,
         same |-> TRUE, outcome |-> "none"]
Fresh == [file |-> 1, text |-> 0, base |-> 0, writing |-> None]

\* The document has file 1. File 2 holds a text of another program.
Init ==
    /\ files = [f \in Files |-> [text |-> f - 1, held |-> {f - 1}]]
    /\ memory = Fresh
    /\ stored = Fresh
    /\ pages = {0}
    /\ save = Idle
    /\ accepted = None
    /\ foreign = {1}
    /\ theirs = {0, 1}
    /\ forgot = FALSE
    /\ lost = FALSE
    /\ used = [texts |-> 1, crashes |-> 0]
    /\ step = <<"Init", 0>>

File == files[memory.file]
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
    /\ UNCHANGED <<files, save, accepted, foreign, theirs, forgot, lost>>

Written(f, text) ==
    [files EXCEPT ![f] = [text |-> text, held |-> @.held \cup {text}]]

External(f) ==
    LET text == used.texts + 1
    IN /\ used.texts < MaxTexts
       /\ used' = [used EXCEPT !.texts = text]
       /\ files' = Written(f, text)
       /\ foreign' = foreign \cup {text}
       /\ theirs' = theirs \cup {text}
       /\ save' = IF save.at = "ready" /\ save.file = f THEN [save EXCEPT !.same = FALSE] ELSE save
       /\ UNCHANGED <<memory, stored, pages, accepted, forgot, lost>>

\* document.ts: #save captures the text
Start == [Idle EXCEPT !.at = "reading", !.file = memory.file, !.text = memory.text]
Save ==
    /\ save.at = "idle"
    /\ save' = Start
    /\ accepted' = None
    /\ UNCHANGED <<files, memory, stored, pages, foreign, theirs, forgot, lost, used>>

\* The caller passes the conflict to the next save.
Accept ==
    /\ save.at = "idle" /\ save.outcome = "conflict"
    /\ accepted' = save.seen
    /\ save' = Start
    /\ UNCHANGED <<files, memory, stored, pages, foreign, theirs, forgot, lost, used>>

\* document.ts: #intend. Storage can fail to keep the intention, and the save continues.
Intend(m) ==
    /\ memory' = m
    /\ \/ Store(m, FALSE) /\ UNCHANGED forgot
       \/ ~Replay /\ UNCHANGED <<stored, pages>> /\ forgot' = TRUE

\* document.ts: #replaceChosen. The user can also choose the file that the document has.
Choose(f) ==
    /\ save.at = "idle"
    /\ save' = [Idle EXCEPT !.at = "ready", !.file = f, !.chosen = TRUE, !.text = memory.text,
                            !.seen = files[f].text]
    /\ Intend([memory EXCEPT !.writing = memory.text,
                             !.file = IF Mutant = "FileRule" THEN f ELSE @])
    /\ accepted' = None
    /\ UNCHANGED <<files, foreign, theirs, lost, used>>

\* The save ends before storage knows it, so a crash can still forget the end.
Finish ==
    /\ memory' = [memory EXCEPT !.file = save.file, !.base = save.text, !.writing = None]
    /\ Store(memory', FALSE) \/ (~Replay /\ UNCHANGED <<stored, pages>>)
    /\ save' = [Idle EXCEPT !.outcome = "written"]
    /\ accepted' = None

\* document.ts: #replace reads the file and finds what it holds.
Read ==
    LET known == File.text \in {memory.base, memory.writing}
        may == known \/ File.text = accepted \/ Mutant = "NothingOverwritten"
    IN /\ save.at = "reading"
       /\ UNCHANGED <<files, theirs, lost, used>>
       /\ \/ /\ File.text = save.text
             /\ Finish
             /\ UNCHANGED <<foreign, forgot>>
          \/ /\ File.text # save.text /\ ~may
             /\ save' = [Idle EXCEPT !.outcome = "conflict", !.seen = File.text]
             /\ foreign' = foreign \ {File.text}
             /\ memory' = IF Mutant = "BaseRule" THEN [memory EXCEPT !.base = File.text] ELSE memory
             /\ UNCHANGED <<stored, pages, accepted, forgot>>
          \/ /\ File.text # save.text /\ may
             /\ save' = [save EXCEPT !.at = "ready", !.seen = File.text, !.same = TRUE]
             /\ Intend([memory EXCEPT
                    !.base = IF Mutant = "BaseWasOnDisk" THEN save.text ELSE File.text,
                    !.writing = IF Mutant = "NoFalseConflict" THEN @ ELSE save.text])
             /\ UNCHANGED <<accepted, foreign>>

\* disk.ts: replaceFile compares the stamp and closes the stream
Replace ==
    LET target == files[save.file]
        consented == save.chosen /\ target.text = save.seen
    IN /\ save.at = "ready"
       /\ IF save.same \/ Mutant = "StampChecked"
          THEN /\ files' = Written(save.file, save.text)
               /\ lost' = (lost \/ (target.text \in foreign /\ ~consented))
               /\ save' = [save EXCEPT !.at = "written"]
          ELSE /\ save' = IF Mutant = "SaveEnds" THEN save
                          ELSE IF save.chosen THEN [Idle EXCEPT !.outcome = "changed"]
                          ELSE [save EXCEPT !.at = "reading"]
               /\ UNCHANGED <<files, lost>>
       /\ UNCHANGED <<memory, stored, pages, accepted, foreign, theirs, forgot, used>>

Record ==
    /\ save.at = "written"
    /\ Finish
    /\ UNCHANGED <<files, foreign, theirs, forgot, lost, used>>

\* open.ts: load, then refresh
Reopen ==
    LET m == stored
        text == files[m.file].text
    IN /\ used.crashes < MaxCrashes
       /\ used' = [used EXCEPT !.crashes = @ + 1]
       /\ save' = Idle /\ accepted' = None
       /\ memory' = IF text \in {m.base, m.writing}
                    THEN [m EXCEPT !.base = text, !.writing = None]
                    ELSE IF m.text = m.base \/ Mutant = "EditsKept"
                    THEN [m EXCEPT !.text = text, !.base = text, !.writing = None]
                    ELSE m
       /\ foreign' = IF memory'.text = text THEN foreign \ {text} ELSE foreign
       /\ Store(memory', FALSE)
       /\ UNCHANGED <<files, theirs, forgot, lost>>

\* A replay cannot stop between a save's start and its first read.
Quiet == Replay => save.at # "reading"
Named(name, f) == step' = IF Replay THEN <<name, f>> ELSE step
Next ==
    \/ Quiet /\ Edit /\ Named("Edit", 0)
    \/ Save /\ Named("Save", 0)
    \/ Accept /\ Named("Accept", 0)
    \/ Read /\ Named("Read", 0)
    \/ Replace /\ Named("Replace", 0)
    \/ Record /\ Named("Record", 0)
    \/ Quiet /\ Reopen /\ Named("Reopen", 0)
    \/ \E f \in Files :
        \/ Quiet /\ External(f) /\ Named("External", f)
        \/ Choose(f) /\ Named("Choose", f)
Spec == Init /\ [][Next]_data /\ WF_data(Read) /\ WF_data(Replace) /\ WF_data(Record)

----
\* A text of another program is never overwritten before the user saw it or chose its file.
NothingOverwritten == ~lost
\* The same rule, broken by an external write after the content check.
StampChecked == NothingOverwritten
\* A conflict shows a text of another program, unless storage failed during a save.
NoFalseConflict == save.outcome = "conflict" /\ ~forgot => save.seen \in theirs
\* The base is always a version that the file of the document had.
BaseWasOnDisk == \A m \in {memory, stored} : m.base \in files[m.file].held
\* Storage always holds the whole text of the base.
BaseKept == stored.base \in pages /\ stored.text \in pages
\* Opening again never replaces a text that has edits.
EditsKept == [][Reopen /\ stored.text # stored.base => memory'.text = stored.text]_data
\* The base changes only on open, on a save that found or wrote it, or on an accepted conflict.
BaseRule ==
    [][memory'.base # memory.base =>
        \/ Reopen
        \/ Record /\ memory'.base = save.text
        \/ Read /\ memory'.base = File.text
                /\ File.text \in {memory.writing, accepted, save.text}]_data
\* The document moves to another file only after a save wrote its text there.
FileRule ==
    [][memory'.file # memory.file =>
        \/ Reopen
        \/ Record /\ save.text \in files[memory'.file].held]_data
\* Each save ends.
SaveEnds == (save.at # "idle") ~> (save.at = "idle")
====
