---- MODULE Flush ----
\* Who writes a document and which file it has, while everything that can change this runs at once:
\* finding out who has the file, both saves, hand-over, take-over, close, and storage that refuses,
\* goes away or is deleted. "I" is a tab whose steps are apart. "It" is another tab, whose steps are
\* one each. The model Journal covers the entries of a text, and Disk the texts of a file.
\* Limit: storage can go away while the browser replaces a file. That save then writes a file that
\* can have another document since. No step of the code can come between.
EXTENDS Integers
CONSTANTS MaxEdits, MaxFaults, MaxOpens, MaxFlushes, MaxSaves, MaxTakes, Saves, Starts, Replay, Mutant
VARIABLES
    disk,  \* the text of each file, a document and its revision, only for a replay
    rows,  \* IndexedDB: for each document its revision, its file and the number of that file's state
    me,    \* what I show, what I know about the file: "fresh", "loose" or "known", and how far
           \* my attempt to take over is
    ack,   \* what a store told me, and whether storage was lost since
    tx,    \* my store: what it holds, whether it says who has the file, and whether that was lost
    lane,  \* the operation of mine that can change who writes or which file: "free" or its name
    look,  \* how far I am with finding out who has the file: "no", "waits", "knows", or "kept" for
           \* the file that the user chose, while a save writes it. "kept" holds the lock also without storage
    keeps, \* the document that I keep closed until storage knows that it lost its file, or none
    lock,  \* who holds the lock to write each document: "me", "it" or "none"
    it,    \* the other tab: its document, whether it writes, asks, its revision and what it heard
    works, \* storage answers me. It always answers the other tab.
    hears, \* the browser tells me when storage goes away
    save,  \* my save: its kind, its step, and the document and file for which it decided
    flush, \* the call of the user, what memory held then, and what it waits for before its own
           \* attempt: the "store" or the "lane" of another operation, or "no"
    used,  \* counts edits, faults, opened documents, flushes, saves and take-overs to bound the model
    step   \* the last action, only for a replay
rest == <<rows, me, ack, tx, lane, look, keeps, lock, it, works, hears, save, flush, used>>
data == <<disk, rest>>

Docs == {1, 2}
None == 0
Nothing == [rev |-> -1, file |-> None, ver |-> -1]
NoTx == [at |-> "none", doc |-> 1, row |-> Nothing, claims |-> FALSE, lost |-> FALSE]
NoSave == [kind |-> "none", at |-> "none", doc |-> 1, file |-> None, rev |-> 0, blind |-> FALSE,
           out |-> "none"]
NoFlush == [at |-> "idle", doc |-> 1, rev |-> 0, ver |-> 0, waits |-> "no"]
Away == [doc |-> None, writes |-> FALSE, asks |-> FALSE, rev |-> 0, file |-> None, ver |-> 0,
         told |-> 0]
Fresh == [mode |-> "write", doc |-> 1, rev |-> 0, file |-> 1, ver |-> 0, knows |-> "fresh",
          touched |-> FALSE, take |-> "no"]
Stored(f) == [rev |-> 1, file |-> f, ver |-> 0]

\* open.ts: openFile. A "new" document stores itself while the opening tab still has the lock for
\* identifying. A "known" one can meet another one that has file 2 ("taken"). Without storage a file
\* opens in memory ("alone"), also when it has an "older" document or one that a "rival" has open.
Init ==
    \E start \in Starts :
        LET known == start \in {"known", "taken"} IN
        /\ rows = [d \in Docs |->
                IF d = 1 THEN IF known THEN Stored(1) ELSE Nothing
                ELSE IF start \in {"older", "rival"} THEN Stored(1)
                ELSE IF start = "taken" THEN Stored(2) ELSE Nothing]
        /\ me = IF known THEN [Fresh EXCEPT !.rev = 1, !.knows = "known", !.touched = TRUE]
                ELSE [Fresh EXCEPT !.mode = IF start = "new" THEN "opening" ELSE @]
        /\ disk = [f \in {1, 2} |-> IF f = 1 THEN <<1, 0>> ELSE <<2, 0>>]
        /\ ack = [row |-> rows[1], sure |-> known]
        /\ tx = NoTx
        /\ lane = "free"
        /\ look = IF start = "new" THEN "knows" ELSE "no"
        /\ keeps = None
        /\ lock = [d \in Docs |-> IF d = 1 THEN "me" ELSE IF start = "rival" THEN "it" ELSE "none"]
        /\ it = IF start = "rival" THEN [Away EXCEPT !.doc = 2, !.writes = TRUE, !.rev = 1, !.file = 1] ELSE Away
        /\ works = (known \/ start = "new")
        /\ hears = TRUE
        /\ save = NoSave
        /\ flush = NoFlush
        /\ used = [edits |-> 0, faults |-> 0, opens |-> 0, flushes |-> 0, saves |-> 0, takes |-> 0]
        /\ step = "Init"

Writes == me.mode \in {"opening", "write", "hand", "closing"}
Now == [rev |-> me.rev, file |-> me.file, ver |-> me.ver]
Newer(one, two) == one.rev >= two.rev /\ one.ver >= two.ver
Sure == me.knows = "known" /\ ack.sure
\* keeper.ts: holds
Holds(row) == Sure /\ Newer(ack.row, row)
\* An older document that took over counts with its own text.
Goal == IF flush.doc = me.doc THEN [rev |-> flush.rev, file |-> None, ver |-> flush.ver] ELSE Now
Shown == IF Sure THEN ack.row.rev ELSE 0
Other == 3 - me.doc
\* No other tab can know a document before its first store, so its lock counts as mine before.
Unlocked(d) == [lock EXCEPT ![d] = "none"]
\* The other document has the file and a tab has it open.
ItHas(f) == it.doc = Other /\ rows[Other].file = f
\* A closed document without a change stores nothing.
Needs == Writes /\ ~Holds(Now) /\ ~(me.knows = "fresh" /\ me.mode = "closing")
\* An uncommitted transaction blocks every other one on its stores.
Busy == Replay /\ tx.at = "sent"
\* The claim to the chosen file reads storage. In a replay the save already has the lane then.
Queued == Replay /\ save.at = "answered"
Asks == lane = "save" /\ save.at = "asks"
\* My store ends with everything that memory holds, so that no other store follows it.
IsLast == tx.at # "none" => tx.row = Now /\ ~tx.lost
\* A save waits for my store. A replay cannot tell whether the save or the next store comes first, so
\* it lets no other store follow.
Contested == /\ Replay /\ tx.at # "none"
             /\ Queued \/ Asks \/ save.at \in {"intends", "moves"}
\* A document that closes tries once before it has the lane. A replay does not make it try again.
Ending == Replay /\ me.mode = "closing" /\ lane = "save"
EndLook == IF look = "kept" THEN UNCHANGED <<look, keeps>> ELSE look' = "no" /\ keeps' = None
\* A look ends the lane of a flush, and the store after a move ends that of a save.
Moved == lane = "save" /\ save.at = "moves" /\ look = "knows"
EndLane == IF lane = "flush" \/ Moved THEN "free" ELSE lane
\* saving.ts: write tries once to store what it is going to write.
Tried == save.at = "intends" /\ tx.at # "none" /\ tx.row.ver >= me.ver
\* Only a replay needs these, and without them the model has fewer states.
Told(out) == IF Replay THEN out ELSE "none"
SavedRev == IF Replay THEN me.rev ELSE 0
EndSave == IF Moved THEN [NoSave EXCEPT !.out = Told("written")] ELSE save

----
\* keeper.ts: touch. From now on no older document can replace this one.
Touched == [me EXCEPT !.touched = TRUE, !.knows = IF @ = "fresh" THEN "loose" ELSE @]

\* document.ts: edit
Edit ==
    /\ me.mode = "write" /\ me.doc = 1 /\ used.edits < MaxEdits
    /\ ~(Contested /\ save.at # "intends")
    /\ me' = [Touched EXCEPT !.rev = @ + 1]
    /\ used' = [used EXCEPT !.edits = @ + 1]
    /\ UNCHANGED <<rows, ack, tx, lane, look, keeps, lock, it, works, hears, save, flush>>

\* document.ts: #identify takes the lock for identifying. Only an operation in the lane may do it.
Outside == \/ Mutant = "JoinsInLane" /\ me.knows = "fresh"
           \/ Mutant = "ClaimsInLane" /\ me.knows = "loose"
CanHear == ~Queued /\ it.asks /\ it.doc = me.doc /\ me.mode = "write" /\ lane = "free"
CanLook ==
    /\ works /\ look = "no" /\ me.knows # "known" /\ tx.at = "none"
    /\ \/ Asks /\ me.mode = "write"
       \/ Needs /\ (lane \in {"hand", "close"} \/ (lane = "free" /\ ~Queued /\ me.mode # "closing"
                       /\ (Replay => ~CanHear)) \/ (Outside /\ save.at = "decides"))
Look ==
    /\ CanLook
    /\ look' = "waits"
    /\ lane' = IF lane = "free" THEN "flush" ELSE lane
    /\ UNCHANGED <<rows, me, ack, tx, keeps, lock, it, works, hears, save, flush, used>>

\* document.ts: #join, and identity.ts: claimFile
CanFind == look = "waits" /\ works
Joins ==
    LET row == rows[Other]
        writes == lock[Other] = "none"
    IN /\ me' = [me EXCEPT !.doc = Other, !.rev = row.rev, !.file = row.file, !.ver = row.ver,
                           !.knows = "known", !.touched = TRUE,
                           !.mode = IF writes THEN "write" ELSE "read"]
       /\ lock' = [lock EXCEPT ![me.doc] = "none", ![Other] = IF writes THEN "me" ELSE @]
       /\ ack' = [row |-> row, sure |-> TRUE]
       /\ EndLook /\ lane' = EndLane
Find ==
    LET has == me.file # None /\ rows[Other].file = me.file
        fresh == me.knows = "fresh" \/ (Mutant = "EditsNeverJoin" /\ me.rev = 1)
    IN /\ CanFind
       /\ IF has /\ fresh /\ me.mode = "write"
          THEN Joins
          ELSE IF me.knows = "fresh" /\ me.mode = "closing"
          THEN EndLook /\ lane' = EndLane /\ UNCHANGED <<me, ack, lock>>
          ELSE /\ look' = "knows"
               /\ keeps' = IF has /\ it.doc # Other THEN Other ELSE None
               /\ me' = IF has /\ it.doc = Other
                        THEN [me EXCEPT !.file = None, !.ver = @ + 1] ELSE me
               /\ UNCHANGED <<ack, lane, lock>>
       /\ UNCHANGED <<rows, tx, it, works, hears, save, flush, used>>

\* keeper.ts: #write. A known document stores outside the lane, and without saying who has the file.
CanSend ==
    /\ works /\ tx.at = "none"
    /\ \/ look = "knows"
       \/ me.knows = "known" /\ (Needs \/ (Asks /\ ~ack.sure))
Send ==
    /\ CanSend
    /\ tx' = [at |-> "sent", doc |-> me.doc, row |-> Now, claims |-> look = "knows", lost |-> FALSE]
    /\ UNCHANGED <<rows, me, ack, lane, look, keeps, lock, it, works, hears, save, flush, used>>

\* journal.ts: store. Without that answer it creates no document that storage lost.
Commit ==
    LET creates == tx.claims \/ rows[tx.doc] # Nothing \/ Mutant = "OneOwner"
    IN /\ tx.at = "sent"
       /\ rows' = [d \in Docs |->
            IF d = tx.doc THEN IF creates THEN tx.row ELSE rows[d]
            ELSE IF d = keeps /\ tx.claims /\ rows[d] # Nothing THEN [rows[d] EXCEPT !.file = None, !.ver = @ + 1]
            ELSE rows[d]]
       /\ tx' = [tx EXCEPT !.at = IF creates THEN "durable" ELSE "missing"]
       /\ UNCHANGED <<me, ack, lane, look, keeps, lock, it, works, hears, save, flush, used>>

Ack ==
    /\ tx.at \in {"durable", "missing"}
    /\ tx' = NoTx
    /\ IF tx.at = "durable"
       THEN /\ me' = [me EXCEPT !.knows = "known", !.mode = IF @ = "opening" THEN "write" ELSE @]
            /\ ack' = [row |-> tx.row, sure |-> ~tx.lost \/ Mutant = "FlushStores"]
            /\ it' = IF it.doc = me.doc /\ ~it.writes THEN [it EXCEPT !.told = tx.row.rev] ELSE it
       ELSE /\ me' = [me EXCEPT !.knows = IF me.touched THEN "loose" ELSE "fresh"]
            /\ UNCHANGED <<ack, it>>
    /\ hears' = TRUE
    /\ IF tx.claims THEN EndLook /\ lane' = EndLane ELSE UNCHANGED <<look, keeps, lane>>
    \* saving.ts: replaceOnce. If storage lost the document, another one can have the file.
    /\ save' = IF save.at = "intends" /\ save.kind = "own"
                  /\ (tx.at = "missing" \/ (Tried /\ tx.lost)) /\ Mutant # "LooksAgain"
               THEN [save EXCEPT !.at = "asks"]
               ELSE IF Tried \/ (save.at = "intends" /\ tx.at = "missing")
               THEN [save EXCEPT !.at = "writes"] ELSE EndSave
    /\ UNCHANGED <<rows, lock, works, flush, used>>

CanEndFlush ==
    /\ flush.at = "waiting" /\ (flush.waits = "lane" => lane # "save" /\ ~Queued)
    /\ (me.mode \in {"read", "closed"} \/ Holds(Goal) \/ ~Needs)
\* keeper.ts: fail. The attempt ends, and with it the hand-over or the end of the document. A save
\* goes on, and then writes the file "blind".
Tries == flush.at = "waiting" /\ ~Holds(Goal)
         /\ ((lane \in {"free", "flush"} /\ ~Queued) \/ (me.knows = "known" /\ flush.waits # "lane"))
Fails(gone) ==
    /\ tx' = NoTx /\ EndLook
    /\ ack' = [ack EXCEPT !.sure = @ /\ ~gone]
    /\ me' = [me EXCEPT
            !.mode = CASE @ \in {"opening", "hand"} -> "write"
                       [] @ = "closing" /\ lane = "close" -> "closed" [] OTHER -> @,
            !.knows = IF Mutant = "FreshYields" /\ me.mode = "opening" THEN "loose" ELSE @]
    /\ lane' = IF lane = "save" THEN EndLane ELSE IF Mutant = "SaveReturns" THEN lane ELSE "free"
    /\ lock' = IF me.mode = "closing" /\ lane = "close" THEN Unlocked(me.doc) ELSE lock
    /\ it' = IF lane = "hand" THEN [it EXCEPT !.asks = FALSE] ELSE it
    /\ save' = IF Asks THEN [save EXCEPT !.at = "decides"]
               ELSE IF Tried \/ (save.at = "intends" /\ tx.at = "none")
               THEN [save EXCEPT !.at = "writes"] ELSE EndSave
    /\ flush' = IF ~Tries /\ lane = "save" THEN flush
                ELSE IF ~Tries \/ flush.waits # "no" THEN [flush EXCEPT !.waits = "no"]
                ELSE [NoFlush EXCEPT !.at = "failed"]
    /\ UNCHANGED <<rows, works>>
\* The quota refuses one store. The connection stays open, so I still hear about the storage.
Refuse ==
    /\ tx.at = "sent" /\ used.faults < MaxFaults /\ ~Ending
    \* A replay cannot tell whose attempt this is.
    /\ (Contested => Asks /\ tx.claims)
    /\ (Replay => (me.mode \in {"opening", "write"} \/ tx.claims) /\ (Tries /\ flush.waits # "no" => ~Newer(tx.row, Goal)))
    /\ used' = [used EXCEPT !.faults = @ + 1]
    /\ Fails(FALSE)
    /\ hears' = (Mutant # "HonestAck")
CanFail ==
    /\ ~works /\ tx.at \in {"none", "sent"} /\ (Replay => ~CanEndFlush)
    /\ \/ tx.at = "sent" \/ look \in {"waits", "knows"} \/ Asks \/ save.at = "intends"
       \/ Needs /\ (me.knows = "known" \/ lane \in {"free", "hand", "close"})
                /\ (ack.sure \/ Tries \/ lane \in {"hand", "close"})
Fail ==
    /\ CanFail
    /\ Fails(TRUE)
    /\ UNCHANGED <<hears, used>>

----
\* document.ts: #saveOwn asks for permission outside the lane.
SaveStarts(kind) ==
    /\ kind \in Saves /\ save.at = "none" /\ me.mode = "write" /\ used.saves < MaxSaves
    /\ used' = [used EXCEPT !.saves = @ + 1]
    /\ kind = "own" => me.file # None
    /\ kind = "elsewhere" => me.file # 2
    /\ save' = [NoSave EXCEPT !.kind = kind, !.at = "question", !.doc = me.doc, !.file = me.file,
                              !.rev = SavedRev]
    /\ UNCHANGED <<rows, me, ack, tx, lane, look, keeps, lock, it, works, hears, flush>>

\* The user answers. saving.ts: replaceOwn decides after its last wait. document.ts: #changeFileOf
\* refuses a document that is not the one of the dialog.
Ends(out) ==
    /\ save' = [NoSave EXCEPT !.out = Told(out)]
    /\ lane' = IF Mutant \in {"FlushReturns", "Closes"} THEN lane ELSE "free"
\* Only a known document stores what it is going to write. The save prepares the text before, and
\* storage can lose the document meanwhile. A replay prepares it at once.
Intends == IF me.knows = "known" THEN "intends" ELSE "writes"
CanEnter == save.at = "answered" /\ lane = "free"
            /\ ~(Busy /\ works /\ save.kind = "elsewhere" /\ me.mode = "write")
Enter ==
    /\ CanEnter
    /\ IF me.mode # "write" \/ (save.kind = "elsewhere" /\ me.doc # save.doc)
       THEN Ends("readonly") /\ UNCHANGED <<look, keeps, me>>
       ELSE IF me.file = None /\ save.kind = "own"
       THEN Ends("inuse") /\ UNCHANGED <<look, keeps, me>>
       ELSE IF save.kind = "own"
       THEN /\ lane' = "save"
            /\ save' = [save EXCEPT !.doc = me.doc, !.file = me.file, !.rev = SavedRev,
                    !.at = IF Mutant = "DecidesAfterAnswer" THEN "writes"
                           ELSE IF Sure \/ Mutant \in {"JoinsInLane", "ClaimsInLane"} THEN "decides"
                           ELSE "asks"]
            /\ UNCHANGED <<look, keeps, me>>
       \* The claim to the chosen file, under the lock for identifying
       ELSE IF works /\ ItHas(2)
       THEN Ends("inuse") /\ UNCHANGED <<look, keeps, me>>
       ELSE /\ lane' = "save"
            /\ save' = [save EXCEPT !.at = Intends, !.file = 2, !.blind = ~works]
            /\ look' = "kept"
            /\ keeps' = IF works /\ rows[Other].file = 2 THEN Other ELSE None
            /\ me' = [me EXCEPT !.ver = @ + 1]
    \* The claim finds out that storage is away.
    /\ LET notices == save'.blind /\ save'.kind = "elsewhere"
       IN ack' = [ack EXCEPT !.sure = @ /\ ~notices]
          /\ tx' = [tx EXCEPT !.lost = @ \/ (notices /\ tx.at # "none")]
    /\ UNCHANGED <<rows, lock, it, works, hears, flush, used>>

CanDecide ==
    /\ lane = "save" /\ look = "no" /\ (Replay => ~CanSend)
    /\ save.at = "decides" \/ (Asks /\ (Sure \/ me.mode # "write"))
Decide ==
    /\ CanDecide
    /\ IF Mutant \in {"JoinsInLane", "ClaimsInLane"}
       THEN save' = [save EXCEPT !.at = "writes", !.blind = TRUE] /\ UNCHANGED <<me, lane>>
       ELSE IF me.mode # "write" THEN Ends("readonly") /\ UNCHANGED me
       ELSE IF me.file = None THEN Ends("inuse") /\ UNCHANGED me
       ELSE LET rev == IF save.doc = me.doc THEN save.rev ELSE SavedRev
            IN IF Replay /\ disk[me.file] = <<me.doc, rev>> THEN Ends("written") /\ UNCHANGED me
               ELSE /\ save' = [save EXCEPT !.at = IF Sure /\ ~Replay THEN "prepares" ELSE Intends, !.doc = me.doc, !.file = me.file,
                                           !.rev = rev, !.blind = ~Sure]
                    /\ me' = [me EXCEPT !.ver = @ + IF Sure /\ ~Replay THEN 0 ELSE 1]
                    /\ UNCHANGED lane
    /\ UNCHANGED <<rows, ack, tx, look, keeps, lock, it, works, hears, flush, used>>

\* saving.ts: replaceOnce, after Disk.encode
Prepare ==
    /\ save.at = "prepares"
    /\ save' = [save EXCEPT !.at = IF me.knows = "known" THEN "intends"
                                   ELSE IF Mutant = "LooksAgain" THEN "writes" ELSE "asks"]
    /\ me' = [me EXCEPT !.ver = @ + IF save'.at = "asks" THEN 0 ELSE 1]
    /\ UNCHANGED <<rows, ack, tx, lane, look, keeps, lock, it, works, hears, flush, used>>

\* disk.ts: replaceFile. An own save ends, and one elsewhere goes on with the move.
Replace ==
    /\ save.at = "writes" /\ (Replay /\ save.kind = "elsewhere" => IsLast)
    /\ (Replay /\ it.asks => save.kind = "elsewhere" \/ rows[save.doc].rev >= save.rev)
    /\ disk' = IF Replay THEN [disk EXCEPT ![save.file] = <<save.doc, save.rev>>] ELSE disk
    /\ IF save.kind = "own" THEN Ends("written") /\ me' = [Touched EXCEPT !.ver = @ + IF Replay THEN 1 ELSE 0]
       ELSE save' = [save EXCEPT !.at = "moves"] /\ me' = Touched /\ UNCHANGED lane
    /\ UNCHANGED <<rows, ack, tx, look, keeps, lock, it, works, hears, flush, used>>

\* keeper.ts: moveTo waits for a store that runs, and stores in the same turn.
CanMove == save.at = "moves" /\ look # "knows" /\ (tx.at = "none" \/ Mutant = "MoveWaits")
Move ==
    /\ CanMove
    /\ me' = [me EXCEPT !.file = 2, !.ver = @ + 1, !.knows = "loose"]
    /\ look' = IF save.blind THEN "no" ELSE "knows"
    /\ IF save.blind THEN Ends("written") ELSE UNCHANGED <<save, lane>>
    /\ UNCHANGED <<rows, ack, tx, keeps, lock, it, works, hears, flush, used>>

----
\* document.ts: flush
FlushStarts ==
    /\ flush.at \notin {"waiting"} /\ used.flushes < MaxFlushes /\ me.mode \in {"write", "read"}
    /\ ~(Contested /\ save.at = "moves")
    /\ flush' = [at |-> "waiting", doc |-> me.doc, rev |-> me.rev, ver |-> me.ver,
                 waits |-> IF me.knows # "known" THEN IF lane = "free" THEN "no" ELSE "lane"
                           ELSE IF tx.at = "none" THEN "no" ELSE "store"]
    /\ used' = [used EXCEPT !.flushes = @ + 1]
    /\ UNCHANGED <<rows, me, ack, tx, lane, look, keeps, lock, it, works, hears, save>>
FlushEnds ==
    /\ CanEndFlush
    /\ flush' = [NoFlush EXCEPT !.at = IF me.mode = "closed" /\ ~Holds(Goal) THEN "failed" ELSE "ok"]
    /\ UNCHANGED <<rows, me, ack, tx, lane, look, keeps, lock, it, works, hears, save, used>>

\* document.ts: #askForLock. An attempt ends with a close, a refusal or the time limit. In the mutant
\* it leaves its question for the lock to the browser if this tab still writes.
GivesUp == [me EXCEPT !.take = IF Mutant = "LockReturns" /\ @ = "asks" /\ Writes THEN "left" ELSE "no"]

\* document.ts: stop, then close in the lane.
Close ==
    /\ me.mode \in {"write", "hand", "read"} /\ used.opens < MaxOpens
    /\ (Replay => flush.at # "waiting" /\ me.mode # "hand") /\ ~Queued
    /\ used' = [used EXCEPT !.opens = @ + 1]
    /\ me' = [GivesUp EXCEPT !.mode = IF @ = "read" THEN "closed" ELSE "closing"]
    /\ lock' = IF me.take = "granted" THEN Unlocked(me.doc) ELSE lock
    /\ UNCHANGED <<rows, ack, tx, lane, look, keeps, it, works, hears, save, flush>>
CanClose == me.mode = "closing" /\ lane = "free"
CloseEnters ==
    /\ CanClose
    /\ lane' = "close"
    /\ UNCHANGED <<rows, me, ack, tx, look, keeps, lock, it, works, hears, save, flush, used>>
CanEnd == lane = "close" /\ tx.at = "none" /\ look = "no" /\ ~Needs
CloseEnds ==
    /\ CanEnd
    /\ me' = [me EXCEPT !.mode = "closed"] /\ lane' = "free" /\ lock' = Unlocked(me.doc)
    /\ UNCHANGED <<rows, ack, tx, look, keeps, it, works, hears, save, flush, used>>

\* document.ts: #handOver
Hear ==
    /\ CanHear
    /\ me' = [me EXCEPT !.mode = "hand"] /\ lane' = "hand"
    /\ UNCHANGED <<rows, ack, tx, look, keeps, lock, it, works, hears, save, flush, used>>
\* The store that ended last tells whether the text is safe, not the one that began the hand-over.
CanLeave == lane = "hand" /\ tx.at = "none" /\ look = "no"
            /\ (me.mode # "hand" \/ ~Needs \/ (Mutant = "KeepsUntilStored" /\ ack.row.rev = me.rev))
Leave ==
    /\ CanLeave
    /\ me' = IF me.mode = "hand" THEN [me EXCEPT !.mode = IF it.asks THEN "read" ELSE "write"] ELSE me
    /\ lock' = IF me'.mode = "read" THEN Unlocked(me.doc) ELSE lock
    /\ lane' = "free"
    /\ UNCHANGED <<rows, ack, tx, look, keeps, it, works, hears, save, flush, used>>

\* A tab that writes takes a text of the document from the disk. The model Disk covers this, so no
\* replay lets it happen.
IsKnownOnDisk(d, row) ==
    Replay /\ row.file # None => disk[row.file][1] # d \/ disk[row.file][2] <= row.rev
\* document.ts: takeOver. A tab that hands over waits for the end of that, and then can still write.
ITake ==
    /\ me.mode \in {"read", "hand"} /\ me.take = "no" /\ used.takes < MaxTakes
    /\ (me.mode = "read" => IsKnownOnDisk(me.doc, me))
    /\ me' = [me EXCEPT !.take = "waits"]
    /\ used' = [used EXCEPT !.takes = @ + 1]
    /\ UNCHANGED <<rows, ack, tx, lane, look, keeps, lock, it, works, hears, save, flush>>
CanAsk == me.take = "waits" /\ (me.mode \in {"read", "write"} \/ Mutant = "LockReturns")
IAsk ==
    /\ CanAsk
    /\ me' = [me EXCEPT !.take = IF me.mode = "write" THEN "no" ELSE "asks"]
    /\ UNCHANGED <<rows, ack, tx, lane, look, keeps, lock, it, works, hears, save, flush, used>>
\* The browser grants the lock in the order of the questions, also to an attempt that ended.
CanGrant == me.take \in {"asks", "left"} /\ lock[me.doc] = "none" /\ (Replay => ~it.asks)
IGet ==
    /\ CanGrant
    /\ lock' = [lock EXCEPT ![me.doc] = "me"]
    /\ me' = [me EXCEPT !.take = IF @ = "asks" THEN "granted" ELSE "no"]
    /\ UNCHANGED <<rows, ack, tx, lane, look, keeps, it, works, hears, save, flush, used>>
\* document.ts: #writeWith. A dialog that is still open belongs to the writer from before.
CanWrite == me.take = "granted" /\ works /\ lane = "free"
IWrite ==
    LET row == rows[me.doc]
        now == [me EXCEPT !.mode = "write", !.take = "no"]
    IN /\ CanWrite
       /\ me' = IF row = Nothing
                THEN [now EXCEPT !.touched = me.rev > 0, !.knows = IF me.rev > 0 THEN "loose" ELSE "fresh"]
                ELSE [now EXCEPT !.rev = row.rev, !.file = row.file, !.ver = row.ver, !.knows = "known",
                                 !.touched = row.rev > 0]
       /\ ack' = [row |-> row, sure |-> TRUE]
       /\ hears' = TRUE
       /\ save' = IF save.kind = "elsewhere" THEN [save EXCEPT !.doc = None] ELSE save
       /\ UNCHANGED <<rows, tx, lane, look, keeps, lock, it, works, flush, used>>
CanGiveUp == me.take = "granted" /\ ~works /\ lane = "free"
IGiveUp ==
    /\ CanGiveUp \/ (~Replay /\ me.take \in {"waits", "asks", "granted"})
    /\ me' = GivesUp
    /\ lock' = IF me.take = "granted" THEN Unlocked(me.doc) ELSE lock
    /\ UNCHANGED <<rows, ack, tx, lane, look, keeps, it, works, hears, save, flush, used>>

----
\* The other tab. It finds my document, or the other one, or makes that one new.
ItReads(d, now) ==
    /\ IsKnownOnDisk(d, now[d])
    /\ used.opens < MaxOpens /\ it.doc = None /\ ~Busy
    /\ used' = [used EXCEPT !.opens = @ + 1]
    /\ rows' = now
    /\ it' = [Away EXCEPT !.doc = d, !.writes = lock[d] = "none", !.rev = now[d].rev, !.file = now[d].file,
                          !.ver = now[d].ver, !.told = now[d].rev]
    /\ lock' = [lock EXCEPT ![d] = IF @ = "none" THEN "it" ELSE @]
    /\ UNCHANGED <<me, ack, tx, lane, look, keeps, works, hears, save, flush>>
ItOpensFile ==
    /\ look = "no"
    /\ LET d == IF rows[me.doc].file = 1 THEN me.doc ELSE Other
       IN /\ rows[d].file = 1 \/ (rows[d] = Nothing /\ d = 2)
          /\ ItReads(d, IF rows[d] = Nothing THEN [rows EXCEPT ![d] = Stored(1)] ELSE rows)
\* The user can also open a document from the list, which needs no look at its file.
ItOpensKnown == rows[Other] # Nothing /\ keeps # Other /\ ItReads(Other, rows)
ItCloses ==
    /\ ~Busy /\ it.doc # None /\ (it.writes => rows[it.doc] # Nothing)
    /\ it' = Away
    /\ lock' = IF it.writes THEN Unlocked(it.doc) ELSE lock
    /\ UNCHANGED <<rows, me, ack, tx, lane, look, keeps, works, hears, save, flush, used>>
\* journal.ts: loadAfter. Only a new number makes a reading tab load the file again.
CanFollow == (Replay => tx.at = "none") /\ it.doc # None /\ ~it.writes /\ rows[it.doc] # Nothing
             /\ (it.rev # rows[it.doc].rev \/ it.ver # rows[it.doc].ver)
Loaded == [it EXCEPT !.rev = rows[it.doc].rev, !.file = rows[it.doc].file, !.ver = rows[it.doc].ver]
ItFollows ==
    /\ CanFollow
    /\ it' = Loaded
    /\ UNCHANGED <<rows, me, ack, tx, lane, look, keeps, lock, works, hears, save, flush, used>>
ItAsks ==
    /\ it.doc = me.doc /\ ~it.writes /\ ~it.asks /\ it.doc # None /\ IsKnownOnDisk(it.doc, it)
    /\ it' = [it EXCEPT !.asks = TRUE]
    /\ UNCHANGED <<rows, me, ack, tx, lane, look, keeps, lock, works, hears, save, flush, used>>
\* document.ts: #writeWith. A tab that is behind what storage lost does not go on.
CanOwn == ~Busy /\ it.asks /\ lock[it.doc] = "none"
ItOwns ==
    LET lost == rows[it.doc] = Nothing
        behind == it.rev < it.told
    IN /\ CanOwn
       /\ it' = IF lost /\ behind /\ Mutant # "NewestGoesOn" THEN [it EXCEPT !.asks = FALSE]
                ELSE [(IF lost THEN it ELSE Loaded) EXCEPT !.asks = FALSE, !.writes = TRUE]
       /\ lock' = IF it'.writes THEN [lock EXCEPT ![it.doc] = "it"] ELSE lock
       /\ UNCHANGED <<rows, me, ack, tx, lane, look, keeps, works, hears, save, flush, used>>
CanHand == it.writes /\ it.doc = me.doc /\ me.take = "asks" /\ rows[it.doc] # Nothing
ItHands ==
    /\ CanHand
    /\ it' = [it EXCEPT !.writes = FALSE]
    /\ lock' = Unlocked(it.doc)
    /\ UNCHANGED <<rows, me, ack, tx, lane, look, keeps, works, hears, save, flush, used>>
\* It stores again what storage lost, and gives its file up if another document has it.
CanRestore == ~Busy /\ look = "no" /\ it.writes /\ rows[it.doc] = Nothing
ItRestores ==
    LET other == 3 - it.doc
        clash == it.file # None /\ rows[other].file = it.file
        yields == clash /\ me.doc = other /\ me.mode # "closed"
        now == [rev |-> it.rev, file |-> IF yields THEN None ELSE it.file, ver |-> it.ver + 1]
    IN /\ CanRestore
       /\ rows' = [d \in Docs |-> IF d = it.doc THEN now
                                 ELSE IF clash /\ ~yields THEN [rows[d] EXCEPT !.file = None, !.ver = @ + 1]
                                 ELSE rows[d]]
       /\ it' = [it EXCEPT !.file = now.file, !.ver = now.ver]
       /\ UNCHANGED <<me, ack, tx, lane, look, keeps, lock, works, hears, save, flush, used>>

----
StorageGoes ==
    /\ works /\ used.faults < MaxFaults
    /\ ~(Busy /\ Queued /\ save.kind = "elsewhere")
    /\ works' = FALSE /\ used' = [used EXCEPT !.faults = @ + 1]
    /\ UNCHANGED <<rows, me, ack, tx, lane, look, keeps, lock, it, hears, save, flush>>
StorageReturns ==
    /\ ~works /\ me.mode # "opening" /\ ~Ending
    /\ works' = TRUE
    /\ UNCHANGED <<rows, me, ack, tx, lane, look, keeps, lock, it, hears, save, flush, used>>
\* database.ts: lose. A newer version of the app, or a deletion, wants the storage.
Loses ==
    /\ ~Contested /\ (Replay /\ tx.at = "durable" => it.doc # me.doc \/ it.writes)
    /\ ack' = [ack EXCEPT !.sure = @ /\ ~hears]
    /\ tx' = [tx EXCEPT !.lost = tx.at # "none" /\ hears]
    /\ keeps' = IF Mutant = "ClaimCoversStore" THEN None ELSE keeps
    /\ used' = [used EXCEPT !.faults = @ + 1]
Warn ==
    /\ works /\ used.faults < MaxFaults /\ me.mode # "opening" /\ ~Ending /\ Loses
    /\ UNCHANGED <<rows, me, lane, look, lock, it, works, hears, save, flush>>
\* A deletion waits for a transaction that runs.
Delete ==
    /\ used.faults < MaxFaults /\ me.mode # "opening" /\ tx.at # "sent" /\ ~Ending /\ Loses
    /\ (Replay => tx.at = "none" /\ ~(ItHas(me.file) /\ me.file # None))
    /\ rows' = [d \in Docs |-> Nothing]
    /\ UNCHANGED <<me, lane, look, lock, it, works, hears, save, flush>>

Answer ==
    /\ save.at = "question"
    /\ (Replay => IsLast \/ (lane = "free" /\ save.kind = "own" /\ Sure))
    \* A new connection waits for the end of the lost one.
    /\ ~(Busy /\ tx.lost /\ save.kind = "elsewhere")
    \* A flush that waited before has the lane before.
    /\ (Replay => ~(flush.at = "waiting" /\ flush.waits = "lane"))
    /\ save' = [save EXCEPT !.at = "answered"]
    /\ UNCHANGED <<rows, me, ack, tx, lane, look, keeps, lock, it, works, hears, flush, used>>

----
Named(name) == step' = IF Replay THEN name ELSE step
\* The code takes these steps by itself. A replay must not choose another step before them.
Prompt == CanLook \/ CanFind \/ CanSend \/ CanFail \/ CanEnter \/ CanDecide \/ CanMove
          \/ CanEndFlush \/ CanClose \/ CanEnd \/ CanHear \/ CanLeave \/ CanFollow \/ CanOwn \/ CanRestore
          \/ CanAsk \/ CanGrant \/ CanWrite \/ CanGiveUp \/ CanHand
Quiet == Replay => ~Prompt
Alone ==
    \/ Look /\ Named("Look")
    \/ Find /\ Named("Find")
    \/ Send /\ Named("Send")
    \/ Fail /\ Named("Fails")
    \/ Enter /\ Named("Enter")
    \/ Decide /\ Named("Decide")
    \/ Prepare /\ Named("Prepare")
    \/ Move /\ Named("Move")
    \/ FlushEnds /\ Named("FlushEnds")
    \/ CloseEnters /\ Named("CloseEnters")
    \/ CloseEnds /\ Named("CloseEnds")
    \/ Hear /\ Named("Hear")
    \/ Leave /\ Named("Leave")
    \/ ItFollows /\ Named("ItFollows")
    \/ ItOwns /\ Named("ItOwns")
    \/ ItRestores /\ Named("ItRestores")
    \/ ItHands /\ Named("ItHands")
    \/ IAsk /\ Named("IAsk")
    \/ IGet /\ Named("IGet")
    \/ IWrite /\ Named("IWrite")
    \/ IGiveUp /\ Named("IGiveUp")
Chosen ==
    \/ Edit /\ Named("Edit")
    \/ Commit /\ Named("Commit")
    \/ Ack /\ Named("Ack")
    \/ Refuse /\ Named("Refuse")
    \/ SaveStarts("own") /\ Named("SaveOwn")
    \/ SaveStarts("elsewhere") /\ Named("SaveElsewhere")
    \/ Answer /\ Named("Answer")
    \/ FlushStarts /\ Named("FlushStarts")
    \/ Close /\ Named("Close")
    \/ ItOpensFile /\ Named("ItOpensFile")
    \/ ItOpensKnown /\ Named("ItOpensKnown")
    \/ ItCloses /\ Named("ItCloses")
    \/ ItAsks /\ Named("ItAsks")
    \/ ITake /\ Named("ITake")
    \/ StorageGoes /\ Named("Fill")
    \/ StorageReturns /\ Named("Free")
    \/ Warn /\ Named("Warn")
    \/ Delete /\ Named("Delete")
Next ==
    \/ (Alone \/ (Quiet /\ Chosen)) /\ UNCHANGED disk
    \/ Quiet /\ Replace /\ Named("Replace")
Fairness ==
    /\ WF_rest(Look) /\ WF_rest(Find) /\ WF_rest(Send) /\ WF_rest(Commit) /\ WF_rest(Ack)
    /\ WF_rest(Fail) /\ WF_rest(Decide) /\ WF_rest(Prepare) /\ WF_rest(Replace) /\ WF_rest(Move) /\ WF_rest(FlushEnds)
    /\ SF_rest(Enter) /\ SF_rest(CloseEnters) /\ WF_rest(CloseEnds) /\ WF_rest(Leave)
    /\ WF_rest(StorageReturns) /\ WF_rest(Answer)
Spec == Init /\ [][Next]_data /\ Fairness

----
\* flush succeeds only when storage holds every edit and every change of the file before the call.
FlushStores ==
    [][flush.at = "waiting" /\ flush'.at = "ok" /\ Writes /\ me.knows # "fresh"
        => Newer(rows[me.doc], Goal)]_data
\* Storage holds every edit that I show as stored.
HonestAck == Writes => Shown <= rows[me.doc].rev \/ Shown = 0
\* Only a document without a change gives way to an older one.
EditsNeverJoin == [][me'.doc # me.doc => ~me.touched]_data
\* A document without a change takes no file from another one.
FreshYields == tx.claims /\ keeps # None => me.touched
\* In storage a file has one document.
OneOwner == rows[1].file = rows[2].file => rows[1].file = None
\* A document stays closed until the store that takes its file ends.
ClaimCoversStore ==
    tx.at = "sent" /\ tx.claims /\ tx.row.file # None /\ rows[Other].file = tx.row.file
        => it.doc # Other
\* A save writes the file of the document that I show, unless storage went away meanwhile. A turn that
\* joins an older document while a save runs breaks this rule.
JoinsInLane ==
    save.at = "writes" /\ save.kind = "own" =>
        /\ me.doc = save.doc /\ me.file = save.file /\ me.mode \in {"write", "closing"}
        /\ save.blind \/ ~ack.sure \/ ~ItHas(save.file)
\* The same rule, broken by a turn that gives the file up while a save runs.
ClaimsInLane == JoinsInLane
\* The same rule, broken by a save that decides before the user answers.
DecidesAfterAnswer ==
    [][save.at \notin {"prepares", "intends", "writes"} /\ save'.at \in {"prepares", "intends", "writes"}
        /\ save.kind = "own" =>
        save'.blind \/ (Sure /\ ~ItHas(me.file))]_data
\* In storage a file has one document, also when a save moves mine while a store of it runs.
MoveWaits == OneOwner
\* A tab lets go only while storage holds its text.
KeepsUntilStored == [][me.mode = "hand" /\ me'.mode = "read" => Newer(rows[me.doc], Now)]_data
\* A tab that heard of a newer text does not write over it.
NewestGoesOn == it.writes => it.rev >= it.told
\* I hold the lock of the document that I write, and no other one, except while I take over.
LockReturns ==
    \A d \in Docs : lock[d] = "me" <=> d = me.doc /\ (Writes \/ me.take = "granted")
\* A save that storage answered does not write the file of a document that a tab has open.
LooksAgain ==
    [][save'.at = "writes" /\ save.kind = "own"
        /\ (save.at = "prepares" \/ (save.at = "intends" /\ tx.at \in {"durable", "missing"}))
        => ~ItHas(save.file)]_data
FlushReturns == (flush.at = "waiting") ~> (flush.at # "waiting")
SaveReturns == (save.at # "none") ~> (save.at = "none")
Closes == (me.mode = "closing") ~> (me.mode = "closed")
====
