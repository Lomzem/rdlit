---- MODULE Journal ----
EXTENDS Integers, Sequences, TLC
CONSTANTS a, b, Tabs, MaxEntries, MaxCrashes, MaxCloses, MaxFaults, Replay, Mutant
VARIABLES
    tab,     \* what each tab holds in memory
    lock,    \* the Web Lock of the document: its owner
    waiting, \* the tabs that wait for the lock, in the order in which they asked
    disk,    \* committed IndexedDB rows: a snapshot and the journal after it
    full,    \* the quota is used up
    log,     \* history: every committed entry, also the pruned ones
    acked,   \* history: every entry that a tab showed as saved
    step,    \* the last action and its tab, only for a replay
    used     \* counts entries, crashes, closes and faults to bound the model
vars == <<tab, lock, waiting, disk, full, log, acked, used>>

None == "none"
Range(s) == {s[i] : i \in DOMAIN s}
Front(s) == SubSeq(s, 1, Len(s) - 1)
Last(s) == s[Len(s)]

----
\* history.ts: edit, travel, replay

Empty == [text |-> <<>>, undo |-> <<>>, redo |-> <<>>, group |-> 0, revision |-> 0]

Apply(h, e) ==
    LET next == [h EXCEPT !.revision = @ + 1] IN
    CASE e.act = "edit" ->
            LET joins == e.group # 0 /\ h.group = e.group /\ h.undo # <<>>
            IN [next EXCEPT !.text = Append(@, e.id),
                            !.undo = IF joins THEN Append(Front(@), Append(Last(@), e.id))
                                     ELSE Append(@, <<e.id>>),
                            !.redo = <<>>,
                            !.group = e.group]
      [] e.act = "undo" ->
            [next EXCEPT !.text = SubSeq(@, 1, Len(@) - Len(Last(h.undo))),
                         !.undo = Front(@), !.redo = Append(@, Last(h.undo)), !.group = 0]
      [] e.act = "redo" ->
            [next EXCEPT !.text = @ \o Last(h.redo),
                         !.redo = Front(@), !.undo = Append(@, Last(h.redo)), !.group = 0]

RECURSIVE ApplyAll(_, _)
ApplyAll(h, entries) ==
    IF entries = <<>> THEN h ELSE ApplyAll(Apply(h, Head(entries)), Tail(entries))

\* journal.ts: load
Load == ApplyAll(disk.snapshot, disk.journal)

----
NoTransaction == [phase |-> None, compact |-> FALSE, history |-> Empty, entries |-> <<>>]
\* A tab is closed, read, taking (it has the lock but not the text), write, hand (it hands over),
\* closing, or ended. An ended tab still shows its last view.
Closed == [mode |-> "closed", history |-> Empty, queue |-> <<>>, dirty |-> FALSE,
           shown |-> "saved", tx |-> NoTransaction, told |-> FALSE, tried |-> FALSE,
           opening |-> FALSE]

Init ==
    /\ tab = [t \in Tabs |-> Closed]
    /\ lock = None
    /\ waiting = <<>>
    /\ disk = [snapshot |-> Empty, journal |-> <<>>]
    /\ full = FALSE
    /\ log = <<>>
    /\ acked = {}
    /\ step = <<"Init", None>>
    /\ used = [entries |-> 0, crashes |-> 0, closes |-> 0, faults |-> 0]

Writes(t) == tab[t].mode \in {"write", "hand", "closing"}
Gone(t) == tab[t].mode \in {"closed", "ended"}
Waits(t) == t \in Range(waiting)
Without(t) == SelectSeq(waiting, LAMBDA other : other # t)
\* An uncommitted readwrite transaction blocks every other transaction on its stores.
Busy == \E t \in Tabs : tab[t].tx.phase = "sent"
Unstored(t) == tab[t].queue # <<>> \/ tab[t].dirty

\* identity.ts: attachKnown. A tab that opens the document tries once to store the time.
Opened(t) ==
    IF lock \in {None, t} \/ Mutant = "OneWriter"
    THEN [Closed EXCEPT !.mode = "write", !.history = Load, !.dirty = Gone(t), !.opening = Gone(t)]
    ELSE [Closed EXCEPT !.mode = "read", !.history = Load]

\* keeper.ts: record
Record(t, act, group, big) ==
    LET e == [id |-> used.entries + 1, act |-> act, group |-> group, big |-> big]
    IN /\ tab[t].mode = "write" /\ ~tab[t].opening
       /\ used.entries < MaxEntries
       /\ used' = [used EXCEPT !.entries = @ + 1]
       /\ tab' = [tab EXCEPT ![t].history = Apply(@, e), ![t].queue = Append(@, e),
                             ![t].shown = IF @ = "unsaved" THEN @ ELSE "saving"]
       /\ UNCHANGED <<lock, waiting, disk, full, log, acked>>

\* A closing tab makes one attempt.
GivesUp(t) == tab[t].mode = "closing" /\ tab[t].tried /\ tab[t].shown = "unsaved"

\* keeper.ts: #write sends one transaction with everything that memory holds
CanBegin(t) ==
    /\ Writes(t)
    /\ tab[t].tx.phase = None
    /\ Unstored(t) /\ ~GivesUp(t)
    /\ ~(Mutant = "Progress" /\ tab[t].shown = "unsaved")
BeginNow(t) ==
    /\ CanBegin(t)
    /\ tab' = [tab EXCEPT
            ![t].tx = [phase |-> "sent", history |-> tab[t].history, entries |-> tab[t].queue,
                       compact |-> \E e \in Range(tab[t].queue) : e.big],
            ![t].tried = tab[t].mode \in {"hand", "closing"},
            ![t].shown = IF Mutant = "HonestSaved" THEN "saved" ELSE @]
    /\ UNCHANGED <<lock, waiting, disk, full, log, acked, used>>

\* document.ts: #handOver starts
CanHear(t) == tab[t].mode = "write" /\ ~tab[t].opening /\ waiting # <<>>
HearNow(t) ==
    /\ CanHear(t)
    /\ Mutant # "HandOverEnds"
    /\ tab' = [tab EXCEPT ![t].mode = "hand", ![t].tried = FALSE]
    /\ UNCHANGED <<lock, waiting, disk, full, log, acked, used>>

\* document.ts: #handOver ends. The writer keeps the document if nobody waits any more.
CanRelease(t) ==
    /\ tab[t].mode = "hand"
    /\ tab[t].tx.phase = None
    /\ ~Unstored(t) \/ Mutant = "NothingStranded"
ReleaseNow(t) ==
    /\ CanRelease(t)
    /\ LET keeps == waiting = <<>> /\ Mutant # "LetsGoForSomeone"
       IN /\ tab' = [tab EXCEPT ![t].mode = IF keeps THEN "write" ELSE "read"]
          /\ lock' = IF keeps THEN lock ELSE None
    /\ UNCHANGED <<waiting, disk, full, log, acked, used>>

\* document.ts: close ends. One attempt to store failed, or storage holds everything.
CanEnd(t) ==
    /\ tab[t].mode = "closing"
    /\ tab[t].tx.phase = None
    /\ ~Unstored(t) \/ GivesUp(t)
EndNow(t) ==
    /\ CanEnd(t)
    /\ tab' = [tab EXCEPT ![t] = [Closed EXCEPT !.mode = "ended", !.history = tab[t].history,
            !.queue = tab[t].queue,
            !.shown = IF Mutant = "HonestEnd" THEN "saved" ELSE tab[t].shown]]
    /\ lock' = None
    /\ UNCHANGED <<waiting, disk, full, log, acked, used>>

\* document.ts: #becomeWriter gets the lock
CanGrant(t) == waiting # <<>> /\ Head(waiting) = t /\ lock = None
GrantNow(t) ==
    /\ CanGrant(t)
    /\ tab' = [tab EXCEPT ![t].mode = "taking"]
    /\ lock' = t
    /\ waiting' = Tail(waiting)
    /\ UNCHANGED <<disk, full, log, acked, used>>

\* document.ts: #writeWith loads the text and starts to write
CanOwn(t) == tab[t].mode = "taking" /\ ~(Replay /\ Busy)
OwnNow(t) ==
    /\ CanOwn(t)
    /\ tab' = [tab EXCEPT ![t] = Opened(t)]
    /\ UNCHANGED <<lock, waiting, disk, full, log, acked, used>>

\* document.ts: #follow
CanFollow(t) == tab[t].mode = "read" /\ tab[t].told /\ ~Waits(t) /\ ~(Replay /\ Busy)
FollowNow(t) ==
    /\ CanFollow(t)
    /\ tab' = [tab EXCEPT ![t].history = Load, ![t].told = FALSE]
    /\ UNCHANGED <<lock, waiting, disk, full, log, acked, used>>

\* The code takes these steps at once. A replay must not choose another step before them.
Prompt(t) ==
    CanBegin(t) \/ CanHear(t) \/ CanRelease(t) \/ CanEnd(t) \/ CanGrant(t) \/ CanOwn(t)
        \/ CanFollow(t)
Quiet == Replay => \A t \in Tabs : ~Prompt(t)
Before(Can(_)) == Replay => \A u \in Tabs : ~Can(u)

Begin(t) == BeginNow(t)
Hear(t) == Before(CanBegin) /\ HearNow(t)
Release(t) == Before(CanBegin) /\ Before(CanHear) /\ ReleaseNow(t)
End(t) == Before(CanBegin) /\ EndNow(t)
Grant(t) == Before(CanBegin) /\ Before(CanHear) /\ Before(CanRelease) /\ Before(CanEnd) /\ GrantNow(t)
Own(t) == Before(CanBegin) /\ OwnNow(t)
Follow(t) ==
    /\ Before(CanBegin) /\ Before(CanHear) /\ Before(CanRelease) /\ Before(CanEnd)
    /\ Before(CanGrant) /\ Before(CanOwn)
    /\ FollowNow(t)

----
Open(t) ==
    /\ Quiet /\ ~(Replay /\ Busy)
    /\ Gone(t)
    /\ tab' = [tab EXCEPT ![t] = Opened(t)]
    /\ lock' = IF lock = None THEN t ELSE lock
    /\ UNCHANGED <<waiting, disk, full, log, acked, used>>

\* keeper.ts compacts when the unsaved text is large. Here one big entry is enough.
EditInGroup(t) == Quiet /\ Record(t, "edit", 1, FALSE)
EditBig(t) == Quiet /\ Record(t, "edit", 0, TRUE)
Undo(t) == Quiet /\ tab[t].history.undo # <<>> /\ Record(t, "undo", 0, FALSE)
Redo(t) == Quiet /\ tab[t].history.redo # <<>> /\ Record(t, "redo", 0, FALSE)

\* journal.ts: store. Rows and prune are one transaction.
Commit(t) ==
    LET tx == tab[t].tx
        snapshot == IF Mutant = "UndoSurvives" THEN [tx.history EXCEPT !.redo = <<>>, !.group = 0]
                    ELSE IF Mutant = "Recovers" THEN disk.snapshot
                    ELSE tx.history
    IN /\ Quiet
       /\ tx.phase = "sent" /\ ~full
       /\ disk' = IF tx.compact THEN [snapshot |-> snapshot, journal |-> <<>>]
                  ELSE [disk EXCEPT !.journal = @ \o tx.entries]
       /\ log' = log \o tx.entries
       /\ tab' = [tab EXCEPT ![t].tx.phase = "durable"]
       /\ UNCHANGED <<lock, waiting, full, acked, used>>

\* keeper.ts: #write after the complete event
Ack(t) ==
    LET tx == tab[t].tx
        rest == SubSeq(tab[t].queue, Len(tx.entries) + 1, Len(tab[t].queue))
    IN /\ Quiet
       /\ tx.phase = "durable" \/ (Mutant = "AckedSurvives" /\ tx.phase = "sent")
       /\ acked' = acked \cup {e.id : e \in Range(tx.entries)}
       /\ tab' = [u \in Tabs |->
            IF u = t THEN [tab[t] EXCEPT !.queue = rest, !.dirty = FALSE, !.tx = NoTransaction,
                                         !.opening = FALSE,
                                         !.shown = IF rest = <<>> THEN "saved" ELSE "saving"]
            ELSE [tab[u] EXCEPT !.told = tab[u].mode = "read"]]
       /\ UNCHANGED <<lock, waiting, disk, full, log, used>>

\* keeper.ts: fail. A writer that cannot store its edits keeps the document. A refusal without an
\* edit concerns only the time.
Fail(t) ==
    LET refuses == tab[t].mode = "hand" /\ tab[t].tried
    IN /\ Quiet
       /\ tab[t].tx.phase = "sent" /\ full
       /\ tab' = [tab EXCEPT ![t].tx = NoTransaction, ![t].opening = FALSE, ![t].dirty = FALSE,
                             ![t].shown = IF tab[t].queue = <<>> THEN "saved" ELSE "unsaved",
                             ![t].queue = IF Mutant = "EditsStay" THEN <<>> ELSE @,
                             ![t].mode = IF refuses THEN "write" ELSE @]
       /\ waiting' = IF refuses THEN <<>> ELSE waiting
       /\ UNCHANGED <<lock, disk, full, log, acked, used>>

Ask(t) ==
    /\ Quiet
    /\ tab[t].mode = "read" /\ ~Waits(t)
    /\ waiting' = Append(waiting, t)
    /\ UNCHANGED <<tab, lock, disk, full, log, acked, used>>

\* The answer limit of takeOver
GiveUp(t) ==
    /\ ~Replay
    /\ Waits(t)
    /\ waiting' = Without(t)
    /\ UNCHANGED <<tab, lock, disk, full, log, acked, used>>

\* document.ts: stop. A tab that waits or that just got the lock lets go at once.
Close(t) ==
    LET ends == ~Writes(t)
        holds == Mutant = "GoneHoldsNothing"
    IN /\ Quiet
       /\ tab[t].mode \in {"read", "taking", "write", "hand"} /\ ~tab[t].opening
       /\ used.closes < MaxCloses
       /\ used' = [used EXCEPT !.closes = @ + 1]
       /\ tab' = [tab EXCEPT ![t].mode = IF ends THEN "ended" ELSE "closing",
                             ![t].told = FALSE, ![t].tried = FALSE]
       /\ waiting' = Without(t)
       /\ lock' = IF tab[t].mode = "taking" /\ ~holds THEN None ELSE lock
       /\ UNCHANGED <<disk, full, log, acked>>

Crash(t) ==
    /\ Quiet
    /\ ~Gone(t)
    /\ used.crashes < MaxCrashes
    /\ used' = [used EXCEPT !.crashes = @ + 1]
    /\ tab' = [tab EXCEPT ![t] = Closed]
    /\ lock' = IF lock = t THEN None ELSE lock
    /\ waiting' = Without(t)
    /\ UNCHANGED <<disk, full, log, acked>>

Fill ==
    /\ Quiet
    /\ ~full /\ used.faults < MaxFaults
    /\ full' = TRUE
    /\ used' = [used EXCEPT !.faults = @ + 1]
    /\ UNCHANGED <<tab, lock, waiting, disk, log, acked>>
Free ==
    /\ Quiet
    /\ full
    /\ full' = FALSE
    /\ UNCHANGED <<tab, lock, waiting, disk, log, acked, used>>

Named(name, t) == step' = IF Replay THEN <<name, t>> ELSE step
Next ==
    \/ Fill /\ Named("Fill", None)
    \/ Free /\ Named("Free", None)
    \/ \E t \in Tabs :
        \/ Open(t) /\ Named("Open", t)
        \/ EditInGroup(t) /\ Named("EditInGroup", t)
        \/ EditBig(t) /\ Named("EditBig", t)
        \/ Undo(t) /\ Named("Undo", t)
        \/ Redo(t) /\ Named("Redo", t)
        \/ Begin(t) /\ Named("Begin", t)
        \/ Commit(t) /\ Named("Commit", t)
        \/ Ack(t) /\ Named("Ack", t)
        \/ Fail(t) /\ Named("Fail", t)
        \/ Ask(t) /\ Named("Ask", t)
        \/ Hear(t) /\ Named("Hear", t)
        \/ Release(t) /\ Named("Release", t)
        \/ End(t) /\ Named("End", t)
        \/ Grant(t) /\ Named("Grant", t)
        \/ Own(t) /\ Named("Own", t)
        \/ Follow(t) /\ Named("Follow", t)
        \/ GiveUp(t) /\ Named("GiveUp", t)
        \/ Close(t) /\ Named("Close", t)
        \/ Crash(t) /\ Named("Crash", t)

Fairness ==
    /\ WF_vars(Free)
    /\ \A t \in Tabs :
        /\ WF_vars(Begin(t)) /\ WF_vars(Commit(t)) /\ WF_vars(Ack(t)) /\ WF_vars(Fail(t))
        /\ WF_vars(Hear(t)) /\ WF_vars(Release(t)) /\ WF_vars(End(t)) /\ WF_vars(Grant(t))
        /\ WF_vars(Own(t)) /\ WF_vars(Follow(t))
Spec == Init /\ [][Next]_vars /\ Fairness

Symmetry == Permutations(Tabs)

----
\* No acknowledged edit is lost.
AckedSurvives == acked \subseteq {e.id : e \in Range(log)}
\* Recovery gives the replay of all committed entries, so also of every acknowledged one.
Recovers ==
    LET all == ApplyAll(Empty, log)
    IN Load.text = all.text /\ Load.revision = all.revision
UndoSurvives ==
    LET all == ApplyAll(Empty, log)
    IN Load.undo = all.undo /\ Load.redo = all.redo /\ Load.group = all.group
\* Only the owner of the lock appends.
OneWriter == \A t \in Tabs : Writes(t) \/ tab[t].tx.phase # None => lock = t
\* A tab that shows "saved" shows nothing that storage does not hold.
HonestSaved ==
    \A t \in Tabs : tab[t].mode # "closed" /\ tab[t].shown = "saved" =>
        IF Writes(t) THEN tab[t].history = Load
        ELSE \E n \in 0..Len(log) : tab[t].history = ApplyAll(Empty, SubSeq(log, 1, n))
\* An edit without acknowledgement stays in the memory of the writer.
EditsStay ==
    \A t \in Tabs : Writes(t) =>
        LET stored == IF tab[t].tx.phase = "durable" THEN Len(tab[t].tx.entries) ELSE 0
        IN tab[t].history =
            ApplyAll(ApplyAll(Empty, log), SubSeq(tab[t].queue, stored + 1, Len(tab[t].queue)))
\* A writer that lets go has no edit left to store, unless it closed and storage refused.
NothingStranded == \A t \in Tabs : ~Writes(t) /\ tab[t].mode # "ended" => tab[t].queue = <<>>
\* The last view of a tab that closed tells whether storage refused its last edits.
HonestEnd == \A t \in Tabs : tab[t].mode = "ended" /\ tab[t].queue # <<>> => tab[t].shown = "unsaved"
\* A closed tab has no lock and waits for none, so another tab can write.
GoneHoldsNothing == \A t \in Tabs : Gone(t) => lock # t /\ ~Waits(t)
\* A writer becomes a reader only for a tab that waits.
LetsGoForSomeone ==
    [][\A t \in Tabs : Writes(t) /\ tab'[t].mode = "read" => waiting # <<>>]_vars

\* While storage works again and again, the writer stores each edit.
Progress == \A t \in Tabs : (tab[t].queue # <<>>) ~> (tab[t].queue = <<>> \/ Gone(t))
HandOverEnds == \A t \in Tabs : Waits(t) ~> ~Waits(t)
====
