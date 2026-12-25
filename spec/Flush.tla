---- MODULE Flush ----
\* How a document that opened without storage gets its place there: a turn first finds out who has
\* the file and then stores, in separate steps, while the user types, saves and flushes. The
\* models Journal and Disk take both as one step.
\* The model assumes that the tab hears at once that the storage went away.
EXTENDS Integers
CONSTANTS MaxTexts, MaxFaults, MaxOpens, Mutant
VARIABLES
    mine,     \* memory: the newest edit, the file, and the number of its last change
    identity, \* what storage knows about the file: "fresh", "loose", "claimed", "known", or
              \* "joined" when the tab continues the other document
    turn,     \* the attempt to store: what it read or wrote, and whether that still counts
    ack,      \* what the tab knows to be stored
    row,      \* the document in IndexedDB
    other,    \* another document: its file in storage, whether a tab has it open, and what
              \* locks it: "no", "identity", or "save"
    lock,     \* who may look for the document of a file: "free", "turn", or "save"
    works,    \* storage accepts transactions
    save,     \* a save to file 2: "idle", "dialog", "writing", or "storing"
    flush,    \* the call of the user, and what memory held then
    reader,   \* a tab that reads along
    used      \* counts edits, faults and opened documents to bound the model
data == <<mine, identity, turn, ack, row, other, lock, works, save, flush, reader, used>>

NoFile == 0
Nothing == [text |-> -1, file |-> NoFile, version |-> -1]
NoTurn == [at |-> "none", doc |-> Nothing, counts |-> TRUE]

Init ==
    /\ mine = [text |-> 0, file |-> 1, version |-> 0]
    /\ identity = "fresh"
    /\ turn = NoTurn
    /\ ack = Nothing
    /\ row = Nothing
    /\ other \in [file : {NoFile, 1, 2}, open : {FALSE}, locked : {"no"}]
    /\ lock = "free"
    /\ works \in BOOLEAN
    /\ save = "idle"
    /\ flush = [at |-> "idle", doc |-> Nothing]
    /\ reader = [doc |-> Nothing, told |-> FALSE]
    /\ used = [faults |-> 0, opens |-> 0]

Newer(one, two) == one.text >= two.text /\ one.version >= two.version
\* keeper.ts: #holds
Holds(doc) == identity = "known" /\ Newer(ack, doc)
IsLoose == identity \in {"fresh", "loose"}
Unlocked == [other EXCEPT !.locked = IF @ = "identity" THEN "no" ELSE @]

----
\* keeper.ts: record. From now on no older document can replace this one.
Edit ==
    /\ identity # "joined" /\ mine.text < MaxTexts
    /\ mine' = [mine EXCEPT !.text = @ + 1]
    /\ identity' = IF identity = "fresh" THEN "loose" ELSE identity
    /\ UNCHANGED <<turn, ack, row, other, lock, works, save, flush, reader, used>>

\* keeper.ts: #turn waits for the lock and reads who has the file.
Needed == identity # "joined" /\ ~Holds(mine) /\ turn.at = "none"
Look ==
    /\ Needed /\ IsLoose /\ works /\ lock = "free"
    /\ lock' = "turn"
    /\ turn' = [at |-> "looking", doc |-> mine, counts |-> TRUE]
    \* A closed document stays locked until the store ends.
    /\ other' = [other EXCEPT !.locked =
                    IF other.file = mine.file /\ ~other.open THEN "identity" ELSE @]
    /\ UNCHANGED <<mine, identity, ack, row, works, save, flush, reader, used>>

\* keeper.ts: #continueOlder and #claimFile
Found ==
    LET has == other.file = turn.doc.file /\ mine.file # NoFile
        joins == has /\ (identity = "fresh" \/ (Mutant = "EditsNeverJoin" /\ turn.doc.text = 0))
        free == Mutant = "LockCoversStore"
    IN /\ turn.at = "looking" /\ turn.counts
       /\ IF joins
          THEN /\ identity' = "joined" /\ turn' = NoTurn /\ lock' = "free"
               /\ other' = [Unlocked EXCEPT !.open = TRUE]
               /\ UNCHANGED mine
          ELSE /\ identity' = "claimed"
               /\ turn' = [turn EXCEPT !.at = "ready"]
               /\ lock' = IF free THEN "free" ELSE lock
               /\ mine' = IF has /\ other.locked = "no"
                          THEN [mine EXCEPT !.file = NoFile, !.version = @ + 1] ELSE mine
               /\ UNCHANGED other
       /\ UNCHANGED <<ack, row, works, save, flush, reader, used>>

\* keeper.ts: #store. A known file needs no look.
Send ==
    /\ turn.at = "ready" \/ (Needed /\ ~IsLoose)
    /\ works /\ ~IsLoose
    /\ turn' = [at |-> "sent", doc |-> mine, counts |-> TRUE]
    /\ UNCHANGED <<mine, identity, ack, row, other, lock, works, save, flush, reader, used>>

Commit ==
    /\ turn.at = "sent" /\ works
    /\ row' = turn.doc
    /\ other' = IF other.locked # "no" /\ other.file = turn.doc.file
                THEN [other EXCEPT !.file = NoFile] ELSE other
    /\ turn' = [turn EXCEPT !.at = "durable"]
    /\ UNCHANGED <<mine, identity, ack, lock, works, save, flush, reader, used>>

FreeTurn == IF lock = "turn" THEN "free" ELSE lock
Ack ==
    /\ turn.at = "durable"
    /\ turn' = NoTurn
    /\ lock' = FreeTurn
    /\ IF turn.counts
       THEN identity' = "known" /\ ack' = turn.doc /\ other' = Unlocked
       ELSE UNCHANGED <<identity, ack, other>>
    /\ flush' = IF Mutant = "FlushStores" /\ flush.at = "waiting"
                THEN [flush EXCEPT !.at = "ok"] ELSE flush
    /\ reader' = [reader EXCEPT !.told = TRUE]
    /\ UNCHANGED <<mine, row, works, save, used>>

\* keeper.ts: fail. A claimed file needs another look, because its store did not happen.
Fail ==
    /\ ~works /\ (Needed \/ turn.at \in {"looking", "ready", "sent"})
    /\ turn' = NoTurn
    /\ lock' = FreeTurn
    /\ identity' = IF identity = "claimed" THEN "loose" ELSE identity
    /\ other' = Unlocked
    /\ flush' = IF flush.at = "waiting" THEN [flush EXCEPT !.at = "failed"] ELSE flush
    /\ UNCHANGED <<mine, ack, row, works, save, reader, used>>

----
\* document.ts: #saveElsewhere. The user types while the dialog is open.
SaveStarts ==
    /\ save = "idle" /\ mine.file # 2 /\ identity # "joined"
    /\ save' = "dialog"
    /\ UNCHANGED <<mine, identity, turn, ack, row, other, lock, works, flush, reader, used>>

\* saving.ts: replaceChosen. An open document keeps its file.
SaveClaims ==
    LET taken == identity = "joined" \/ (works /\ other.file = 2 /\ other.open)
    IN /\ save = "dialog" /\ (works /\ ~taken => lock = "free")
       /\ save' = IF taken THEN "idle" ELSE "writing"
       /\ lock' = IF works /\ ~taken THEN "save" ELSE lock
       /\ identity' = IF identity = "fresh" /\ ~taken THEN "loose" ELSE identity
       /\ other' = IF works /\ ~taken THEN [other EXCEPT !.locked = IF other.file = 2 THEN "save" ELSE @] ELSE other
       /\ UNCHANGED <<mine, turn, ack, row, works, flush, reader, used>>

\* keeper.ts: moveTo waits for the turn.
SaveMoves ==
    /\ save = "writing" /\ (turn.at = "none" \/ Mutant = "TurnKeepsClaim")
    /\ mine' = [mine EXCEPT !.file = 2, !.version = @ + 1]
    /\ identity' = IF lock = "save" THEN "claimed" ELSE "loose"
    /\ turn' = [turn EXCEPT !.counts = FALSE]
    /\ save' = IF lock = "save" THEN "storing" ELSE "idle"
    /\ other' = [other EXCEPT !.locked = IF @ = "save" THEN "identity" ELSE "no"]
    /\ UNCHANGED <<ack, row, lock, works, flush, reader, used>>

SaveEnds ==
    /\ save = "storing" /\ identity # "claimed" /\ Mutant # "FlushReturns"
    /\ save' = "idle" /\ lock' = "free"
    /\ UNCHANGED <<mine, identity, turn, ack, row, other, works, flush, reader, used>>

\* document.ts: flush
FlushStarts ==
    /\ flush.at = "idle"
    /\ flush' = [at |-> "waiting", doc |-> mine]
    /\ UNCHANGED <<mine, identity, turn, ack, row, other, lock, works, save, reader, used>>
FlushEnds ==
    /\ flush.at = "waiting" /\ (identity = "joined" \/ Holds(flush.doc))
    /\ flush' = [flush EXCEPT !.at = "ok"]
    /\ UNCHANGED <<mine, identity, turn, ack, row, other, lock, works, save, reader, used>>

\* journal.ts: loadAfter. Only a new number makes the reader load the file again.
Follow ==
    LET all == row.version # reader.doc.version /\ (Mutant # "ReaderFollows" \/ reader.doc = Nothing)
    IN /\ reader.told /\ works /\ row # Nothing
       /\ reader' = [doc |-> IF all THEN row ELSE [reader.doc EXCEPT !.text = row.text],
                     told |-> FALSE]
       /\ UNCHANGED <<mine, identity, turn, ack, row, other, lock, works, save, flush, used>>

----
Fill ==
    /\ works /\ used.faults < MaxFaults
    /\ works' = FALSE /\ used' = [used EXCEPT !.faults = @ + 1]
    /\ UNCHANGED <<mine, identity, turn, ack, row, other, lock, save, flush, reader>>
Free ==
    /\ ~works
    /\ works' = TRUE
    /\ UNCHANGED <<mine, identity, turn, ack, row, other, lock, save, flush, reader, used>>

\* The browser deletes the storage. keeper.ts: doubt
Lose ==
    /\ used.faults < MaxFaults /\ used' = [used EXCEPT !.faults = @ + 1]
    /\ row' = Nothing /\ ack' = Nothing
    /\ other' = [file |-> NoFile, open |-> FALSE, locked |-> "no"]
    /\ identity' = IF identity \in {"fresh", "joined"} \/ Mutant = "OneOwner" THEN identity
                   ELSE "loose"
    /\ turn' = IF turn.at = "durable" THEN [turn EXCEPT !.counts = FALSE] ELSE NoTurn
    /\ lock' = IF turn.at = "durable" THEN lock ELSE FreeTurn
    /\ UNCHANGED <<mine, works, save, flush, reader>>

\* open.ts: openFile in another tab. It reads along if storage has this document for the file.
OtherOpens(f) ==
    /\ works /\ lock = "free" /\ used.opens < MaxOpens
    /\ ~other.open /\ other.locked = "no" /\ other.file \in {NoFile, f} /\ row.file # f
    /\ other' = [file |-> f, open |-> TRUE, locked |-> "no"]
    /\ used' = [used EXCEPT !.opens = @ + 1]
    /\ UNCHANGED <<mine, identity, turn, ack, row, lock, works, save, flush, reader>>
OtherCloses ==
    /\ other.open /\ identity # "joined"
    /\ other' = [other EXCEPT !.open = FALSE]
    /\ UNCHANGED <<mine, identity, turn, ack, row, lock, works, save, flush, reader, used>>

Tab == \/ Look \/ Found \/ Send \/ Commit \/ Ack \/ Fail \/ SaveClaims \/ SaveMoves \/ SaveEnds
       \/ FlushEnds \/ Follow
Next == Tab \/ Edit \/ SaveStarts \/ FlushStarts \/ Fill \/ Free \/ Lose \/ OtherCloses
        \/ \E f \in {1, 2} : OtherOpens(f)
Fairness ==
    /\ WF_data(Look) /\ WF_data(Found) /\ WF_data(Send) /\ WF_data(Commit) /\ WF_data(Ack)
    /\ WF_data(Fail) /\ SF_data(SaveClaims) /\ SF_data(SaveMoves) /\ WF_data(SaveEnds)
    /\ WF_data(FlushEnds) /\ WF_data(Free)
Spec == Init /\ [][Next]_data /\ Fairness

----
\* flush succeeds only when storage holds every edit and every change of the file before the call.
FlushStores ==
    [][flush.at = "waiting" /\ flush'.at = "ok" => identity = "joined" \/ Newer(row, flush.doc)]_data
\* Only a document without an edit gives way to an older one.
EditsNeverJoin == identity = "joined" => mine.text = 0
\* In storage a file has one document.
OneOwner == row.file # NoFile => other.file # row.file
\* The same rule, broken when another tab can look between the look and the store.
LockCoversStore == OneOwner
\* The same rule, broken by a save that moves the document while a store has a claim.
TurnKeepsClaim == OneOwner
\* A tab that read the last news shows the file and the text that storage holds.
ReaderFollows ==
    ~reader.told /\ turn.at # "durable" /\ row # Nothing => reader.doc = row
\* Each flush ends, with a success or with a failure.
FlushReturns == (flush.at = "waiting") ~> (flush.at # "waiting")
====
