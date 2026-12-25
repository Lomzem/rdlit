---- MODULE Edits ----
\* The values that the user changes in the map, on their way from a box to the text: a draft, then a
\* place in a queue, then a request to the Worker, which prepares the change for one revision. At the
\* same time the user types in the source, takes back steps, and the Worker crashes.
\* A value is the number of its draft. The source writes the number of the revision below zero.
\* Limit: the library is only the function that gives one register one value. The checks of `change.ts`
\* against a change of something else have their own tests.
EXTENDS Integers, Sequences, FiniteSets
CONSTANTS MaxDrafts, MaxTyped, MaxUndo, MaxFaults, Replay, Mutant
VARIABLES
    text,     \* the value of each register, or None if the text does not have it
    rev,      \* the revision of that text
    undo,     \* the texts before, the last one first
    draft,    \* the value in a box, and whether it came back with a refusal
    sel,      \* the register with the boxes
    queue,    \* the values that the text does not have yet
    asked,    \* the request in work: its revision and text, the value that it puts there, and the
              \* registers of its text that the current one still has
    map,      \* the revision and the values of the shown map, and its registers that the text still has
    progress, \* what the page shows: "reading", "ready" or "stopped"
    work,     \* whether the Worker has something to do
    failures, \* how often a Worker failed since the last answer or edit
    ended,    \* where each value ended: in the text, refused or dropped, in this order
    used,     \* counts what the user and the Worker do, to bound the model
    step      \* the last action, only for a replay
vars == <<text, rev, undo, draft, sel, queue, asked, map, progress, work, failures, ended, used, step>>

None == -100
Registers == 1..2
MostFailures == 3
NoDraft == [reg |-> None, value |-> 0, refused |-> FALSE]
NoRequest == [rev |-> None, text |-> <<>>, live |-> {}, reg |-> None, value |-> 0]
In(values) == {reg \in Registers : values[reg] # None}
Did(name, reg) == step' = IF Replay THEN <<name, reg>> ELSE <<"", None>>

Init ==
    /\ text = <<0, 0>>
    /\ rev = 0
    /\ undo = <<>>
    /\ draft = NoDraft
    /\ sel = None
    /\ queue = <<>>
    /\ asked = NoRequest
    /\ map = [rev |-> 0, text |-> text, live |-> In(text)]
    /\ progress = "ready"
    /\ work = FALSE
    /\ failures = 0
    /\ ended = <<>>
    /\ used = [drafts |-> 0, typed |-> 0, undone |-> 0, faults |-> 0]
    /\ step = <<"Init", None>>

\* The loop sends as soon as it can. The model lets other steps come first, but a replay cannot.
CanSend == work /\ asked = NoRequest
Others == ~(Replay /\ CanSend)

End(entries, how) == [index \in 1..Len(entries) |-> [value |-> entries[index].value, how |-> how]]
\* The first refused value goes back into its box, unless the user types in another one.
Returned(entries) ==
    LET isHere(entry) == entry.reg = sel
        here == SelectSeq(entries, isHere) IN
    IF here # <<>> /\ draft = NoDraft
    THEN [reg |-> sel, value |-> here[1].value, refused |-> TRUE]
    ELSE draft

----
\* editing.svelte.ts: type. A box shows only what the map and the text have. A register that comes
\* back after it was removed is a new one, which the old map does not have.
Type(reg) ==
    /\ Others
    /\ reg \in map.live
    /\ draft = NoDraft \/ (draft.refused /\ draft.reg = reg)
    /\ used.drafts < MaxDrafts
    /\ used' = [used EXCEPT !.drafts = @ + 1]
    /\ draft' = [reg |-> reg, value |-> used.drafts + 1, refused |-> FALSE]
    /\ sel' = reg
    /\ Did("Type", reg)
    /\ UNCHANGED <<text, rev, undo, queue, asked, map, progress, work, failures, ended>>

\* editing.svelte.ts: commit. A refused value stays in its box.
Commit ==
    /\ Others
    /\ draft # NoDraft /\ ~draft.refused
    /\ draft' = NoDraft
    /\ queue' = Append(queue, [reg |-> draft.reg, value |-> draft.value])
    /\ work' = TRUE
    /\ failures' = 0
    /\ Did("Commit", None)
    /\ UNCHANGED <<text, rev, undo, sel, asked, map, progress, ended, used>>

----
\* The text changes, and with it the places of the values that wait. One without a place cannot stay.
Change(next, typed) ==
    LET isThere(entry) == next[entry.reg] # None
        gone(entry) == ~isThere(entry) IN
    /\ text' = next
    /\ rev' = rev + 1
    /\ queue' = SelectSeq(queue, isThere)
    /\ ended' = ended \o End(SelectSeq(queue, gone), "refused")
    /\ draft' = IF draft # NoDraft /\ next[draft.reg] = None THEN NoDraft ELSE draft
    /\ sel' = IF sel # None /\ next[sel] = None THEN None ELSE sel
    /\ progress' = "reading"
    /\ work' = TRUE
    /\ failures' = 0
    /\ used' = typed
    /\ map' = [map EXCEPT !.live = @ \cap In(next)]
    /\ asked' = [asked EXCEPT !.live = @ \cap In(next)]

Source(next) ==
    /\ Others
    /\ used.typed < MaxTyped
    /\ undo' = <<text>> \o undo
    /\ Change(next, [used EXCEPT !.typed = @ + 1])
Write == \E reg \in Registers :
    text[reg] # None /\ Source([text EXCEPT ![reg] = -rev - 1]) /\ Did("Write", reg)
Remove == \E reg \in Registers :
    text[reg] # None /\ Source([text EXCEPT ![reg] = None]) /\ Did("Remove", reg)
Add == \E reg \in Registers :
    text[reg] = None /\ Source([text EXCEPT ![reg] = 0]) /\ Did("Add", reg)

\* session.svelte.ts: undo. The first of these that there is: the draft, the last value that waits,
\* the last step of the text.
Undo ==
    /\ Others
    /\ used.undone < MaxUndo
    /\ LET count == [used EXCEPT !.undone = @ + 1] IN
       IF draft # NoDraft THEN
           /\ draft' = NoDraft
           /\ used' = count
           /\ UNCHANGED <<text, rev, undo, sel, queue, asked, map, progress, work, failures, ended>>
       ELSE IF queue # <<>> THEN
           /\ queue' = SubSeq(queue, 1, Len(queue) - 1)
           /\ ended' = ended \o End(<<queue[Len(queue)]>>, "dropped")
           /\ used' = count
           /\ UNCHANGED <<text, rev, undo, draft, sel, asked, map, progress, work, failures>>
       ELSE
           /\ undo # <<>>
           /\ undo' = Tail(undo)
           /\ Change(Head(undo), count)
    /\ Did("Undo", None)

----
\* compiler.ts: useWorker
Send ==
    /\ CanSend
    /\ LET isEdit == queue # <<>>
           entry == queue[IF Mutant = "InOrder" THEN Len(queue) ELSE 1] IN
       asked' = [rev |-> rev, text |-> text, live |-> In(text),
                 reg |-> IF isEdit THEN entry.reg ELSE None,
                 value |-> IF isEdit THEN entry.value ELSE 0]
    /\ Did("Send", None)
    /\ UNCHANGED <<text, rev, undo, draft, sel, queue, map, progress, work, failures, ended, used>>

Rest(isReady, waiting) == work' = (~(isReady /\ waiting = <<>>) \/ Mutant = "Settles")

\* compiler.ts: receive
Read ==
    /\ map' = [rev |-> asked.rev, text |-> asked.text, live |-> asked.live]
    /\ progress' = IF asked.rev = rev THEN "ready" ELSE "reading"
    /\ Rest(asked.rev = rev, queue)
    /\ UNCHANGED <<text, rev, undo, draft, queue, ended>>

\* compiler.ts: changeText. The answer has a change of the text that the Worker had.
Take(entry) ==
    LET from == IF Mutant = "OnlyItsValue" THEN asked.text ELSE text
        other(one) == one.value # entry.value
        waiting == SelectSeq(queue, other) IN
    /\ text' = [from EXCEPT ![entry.reg] = entry.value]
    /\ rev' = rev + 1
    /\ undo' = IF Mutant = "OneStep" THEN undo ELSE <<text>> \o undo
    /\ queue' = waiting
    /\ ended' = ended \o End(<<entry>>, "done")
    /\ map' = IF Mutant = "ReadyIsCurrent" THEN map ELSE [rev |-> rev + 1, text |-> text', live |-> In(text')]
    /\ draft' = IF Mutant = "DraftStays" THEN NoDraft ELSE draft
    /\ progress' = "ready"
    /\ Rest(TRUE, waiting)

Answer ==
    /\ Others
    /\ asked # NoRequest
    /\ asked' = NoRequest
    /\ failures' = 0
    /\ LET entry == [reg |-> asked.reg, value |-> asked.value]
           isCurrent == asked.rev = rev \/ Mutant = "OnlyItsValue"
           isWaiting == \E index \in 1..Len(queue) : queue[index].value = asked.value IN
       IF asked.reg = None THEN Read
       ELSE IF isCurrent /\ (isWaiting \/ Mutant = "EndsOnce") THEN Take(entry)
       ELSE /\ Rest(progress = "ready", queue)
            /\ UNCHANGED <<text, rev, undo, draft, queue, map, progress, ended>>
    /\ Did("Answer", None)
    /\ UNCHANGED <<sel, used>>

\* compiler.ts: refuse
Crash ==
    /\ Others
    /\ asked # NoRequest
    /\ used.faults < MaxFaults
    /\ used' = [used EXCEPT !.faults = @ + 1]
    /\ asked' = NoRequest
    /\ failures' = failures + 1
    /\ IF failures + 1 < MostFailures THEN UNCHANGED <<draft, queue, progress, work, ended>> ELSE
       /\ work' = FALSE
       /\ progress' = IF progress = "reading" THEN "stopped" ELSE progress
       /\ queue' = <<>>
       /\ ended' = IF Mutant = "NothingLost" THEN ended ELSE ended \o End(queue, "refused")
       /\ draft' = Returned(queue)
    /\ Did("Crash", None)
    /\ UNCHANGED <<text, rev, undo, sel, map>>

Next ==
    \/ \E reg \in Registers : Type(reg)
    \/ Commit \/ Undo
    \/ Write \/ Remove \/ Add
    \/ Send \/ Answer \/ Crash
Fairness == WF_vars(Send) /\ WF_vars(Answer)
Spec == Init /\ [][Next]_vars /\ Fairness

----
Values(entries) == {entries[index].value : index \in 1..Len(entries)}
\* Each value waits, or it ended in one way.
EndsOnce ==
    /\ Cardinality(Values(ended)) = Len(ended)
    /\ Values(ended) \cap Values(queue) = {}
\* "ready" means that the page shows the current text.
ReadyIsCurrent == progress = "ready" => map = [rev |-> rev, text |-> text, live |-> In(text)]
\* The text takes the values in the order of the user.
InOrder ==
    \A one, other \in 1..Len(ended) :
        one < other /\ ended[one].how = "done" /\ ended[other].how = "done"
        => ended[one].value < ended[other].value
\* A value goes away only by the user, by a refusal, or into the text.
NothingLost == [][\A value \in Values(queue) : value \in Values(queue') \cup Values(ended')]_vars

IsTaken == Len(ended') > Len(ended) /\ ended'[Len(ended')].how = "done"
Taken == ended'[Len(ended')].value
\* A value changes one register, and nothing that the user typed meanwhile.
OnlyItsValue ==
    [][IsTaken => \A reg \in Registers : text'[reg] # text[reg] => text'[reg] = Taken]_vars
\* One step of undo takes it back.
OneStep == [][IsTaken => undo' # <<>> /\ Head(undo') = text /\ Tail(undo') = undo]_vars
\* What the Worker does never changes what stands in a box.
DraftStays == [][asked'.rev # asked.rev /\ draft # NoDraft => draft' = draft]_vars
\* When the user stops, no value waits.
Settles == <>[](queue = <<>> /\ asked = NoRequest)
====
