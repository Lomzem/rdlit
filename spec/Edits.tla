---- MODULE Edits ----
\* The edits of the map on their way to the text: a draft in a box or a command, then a place in a
\* queue, then a request to the Worker, which prepares the change for one revision. At the same time
\* the user types in the source, takes back steps, cancels, reloads the page, and the Worker crashes.
\* The command deletes the selected register. The other commands take the same way.
\* An edit is known by its number, which is also the value from a box. The source writes the number of
\* the revision below zero.
\* The two "registers" of the model are two registers of a file or, with Together, two fields of one.
\* Then the number of a field changes when the text loses the other one.
\* Limit: the library is only the function that gives one register one value. The checks of `change.ts`
\* against a change of something else have their own tests.
EXTENDS Integers, Sequences, FiniteSets
CONSTANTS MaxDrafts, MaxTyped, MaxUndo, MaxFaults, MaxCancels, MaxReloads, Together, Replay, Mutant
VARIABLES
    text,     \* the value of each register, or None if the text does not have it
    rev,      \* the revision of that text
    undo,     \* the texts before, the last one first
    draft,    \* the value in a box, and whether it came back with a refusal
    sel,      \* the register with the boxes, or NoField if only its field is gone
    queue,    \* the edits that the text does not have yet
    asked,    \* the request in work: its revision and text, the edit that it prepares, and the
              \* registers of its text that the current one still has
    map,      \* the revision and the values of the shown map, and its registers that the text still has
    progress, \* what the page shows: "reading", "ready" or "stopped"
    work,     \* whether the Worker has something to do
    told,     \* whether the Worker in use told about a text
    failures, \* how often a Worker failed since the last answer or edit
    ended,    \* how each edit ended: in the text, refused, dropped, or left with the page
    question, \* whether the browser asked before the last reload
    used,     \* counts what the user and the Worker do, to bound the model
    step      \* the last action, only for a replay
vars == <<text, rev, undo, draft, sel, queue, asked, map, progress, work, told, failures, ended, question,
          used, step>>

None == -100
NoField == 0
Registers == 1..2
MostFailures == 3
NoDraft == [reg |-> None, value |-> 0, refused |-> FALSE]
NoRequest == [rev |-> None, text |-> <<>>, live |-> {}, reg |-> None, kind |-> "", value |-> 0]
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
    /\ told = TRUE
    /\ failures = 0
    /\ ended = <<>>
    /\ question = FALSE
    /\ used = [edits |-> 0, typed |-> 0, undone |-> 0, faults |-> 0, cancels |-> 0, reloads |-> 0]
    /\ step = <<"Init", None>>

\* The loop sends as soon as it can. The model lets other steps come first, but a replay cannot.
CanSend == work /\ asked = NoRequest
Others == ~(Replay /\ CanSend)

End(entries, how) == [index \in 1..Len(entries) |-> [value |-> entries[index].value, how |-> how]]
IsCommand(entry) == entry.kind = "command"
IsValue(entry) == entry.kind = "value"
\* The first refused value goes back into its box, unless the user types in another one.
Returned(entries) ==
    LET isHere(entry) == IsValue(entry) /\ (entry.reg = sel \/ (Together /\ sel # None))
        here == SelectSeq(entries, isHere) IN
    IF here # <<>> /\ draft = NoDraft
    THEN [reg |-> here[1].reg, value |-> here[1].value, refused |-> TRUE]
    ELSE draft

----
\* editing.svelte.ts: type. A box shows only what the map and the text have. A register that comes
\* back after it was removed is a new one, which the old map does not have.
Type(reg) ==
    /\ Others
    /\ reg \in map.live
    /\ draft = NoDraft \/ (draft.refused /\ draft.reg = reg)
    /\ used.edits < MaxDrafts
    /\ used' = [used EXCEPT !.edits = @ + 1]
    /\ draft' = [reg |-> reg, value |-> used.edits + 1, refused |-> FALSE]
    /\ sel' = reg
    /\ Did("Type", reg)
    /\ UNCHANGED <<text, rev, undo, queue, asked, map, progress, work, failures, ended, question>>

\* editing.svelte.ts: commit. A refused value stays in its box.
Commit ==
    /\ Others
    /\ draft # NoDraft /\ ~draft.refused
    /\ draft' = NoDraft
    /\ queue' = Append(queue, [reg |-> draft.reg, kind |-> "value", value |-> draft.value])
    /\ work' = TRUE
    /\ failures' = 0
    /\ Did("Commit", None)
    /\ UNCHANGED <<text, rev, undo, sel, asked, map, progress, ended, question, used>>

\* arranging.svelte.ts: delete. Only one command is on its way at a time.
Delete ==
    /\ Others
    /\ sel \in map.live
    /\ draft = NoDraft
    /\ SelectSeq(queue, IsCommand) = <<>>
    /\ used.edits < MaxDrafts
    /\ used' = [used EXCEPT !.edits = @ + 1]
    /\ queue' = Append(queue, [reg |-> sel, kind |-> "command", value |-> used.edits + 1])
    /\ work' = TRUE
    /\ failures' = 0
    /\ Did("Delete", sel)
    /\ UNCHANGED <<text, rev, undo, draft, sel, asked, map, progress, ended, question>>

\* arranging.svelte.ts: return. Its register is selected again, but a draft keeps its box. A field
\* that goes away leaves its register selected.
Return(entries) == IF Together \/ entries = <<>> \/ draft # NoDraft THEN sel ELSE entries[1].reg

\* arranging.svelte.ts: cancel. It takes back the command, but not one that the text has already.
Cancel ==
    /\ Others
    /\ used.cancels < MaxCancels
    /\ used' = [used EXCEPT !.cancels = @ + 1]
    /\ IF Mutant = "CancelDrops" THEN UNCHANGED <<queue, ended, sel>> ELSE
       /\ queue' = SelectSeq(queue, IsValue)
       /\ sel' = Return(SelectSeq(queue, IsCommand))
       /\ ended' = ended \o End(SelectSeq(queue, IsCommand), "dropped")
    /\ Did("Cancel", None)
    /\ UNCHANGED <<text, rev, undo, draft, asked, map, progress, work, failures, question>>

\* leave-guard.svelte. The browser asks, and the user goes on. Storage has the text
\* and its steps, and the new page starts with them.
Reload ==
    /\ Others
    /\ used.reloads < MaxReloads
    /\ used' = [used EXCEPT !.reloads = @ + 1]
    /\ question' = ((queue # <<>> \/ draft # NoDraft) /\ Mutant # "AsksBefore")
    /\ ended' = ended \o End(queue, "left")
    /\ queue' = <<>>
    /\ draft' = NoDraft
    /\ sel' = None
    /\ asked' = NoRequest
    /\ map' = [rev |-> None, text |-> <<None, None>>, live |-> {}]
    /\ progress' = "reading"
    /\ work' = TRUE
    /\ failures' = 0
    /\ Did("Reload", None)
    /\ UNCHANGED <<text, rev, undo>>

----
SelIn(next) ==
    IF sel \notin Registers \/ next[sel] # None THEN sel ELSE IF Together THEN NoField ELSE None

\* editing.svelte.ts: move. A value whose place is gone has no box to go back to.
Moved(entries, next) ==
    LET isThere == draft # NoDraft /\ next[draft.reg] # None
        others == {reg \in Registers : next[reg] # None} IN
    IF Mutant = "OwnBox" /\ draft = NoDraft /\ entries # <<>> /\ others # {}
    THEN [reg |-> CHOOSE reg \in others : TRUE, value |-> entries[1].value, refused |-> TRUE]
    ELSE IF isThere THEN draft ELSE NoDraft

\* The text changes, and with it the places of the values that wait. One without a place cannot stay.
Change(next, typed) ==
    LET isThere(entry) == next[entry.reg] # None
        gone(entry) == ~isThere(entry) IN
    /\ text' = next
    /\ rev' = rev + 1
    /\ queue' = SelectSeq(queue, isThere)
    /\ ended' = ended \o End(SelectSeq(queue, gone), "refused")
    /\ draft' = Moved(SelectSeq(queue, gone), next)
    /\ sel' = SelIn(next)
    /\ progress' = "reading"
    /\ work' = TRUE
    /\ failures' = 0
    /\ used' = typed
    /\ map' = [map EXCEPT !.live = @ \cap In(next)]
    /\ asked' = [asked EXCEPT !.live = @ \cap In(next)]
    /\ UNCHANGED question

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

\* session.svelte.ts: undo. The first of these that there is: the draft, the last edit that waits,
\* the last step of the text.
Undo ==
    /\ Others
    /\ used.undone < MaxUndo
    /\ LET count == [used EXCEPT !.undone = @ + 1] IN
       IF draft # NoDraft THEN
           /\ draft' = NoDraft
           /\ used' = count
           /\ UNCHANGED <<text, rev, undo, sel, queue, asked, map, progress, work, failures, ended,
                          question>>
       ELSE IF queue # <<>> /\ ~(Mutant = "NewestFirst" /\ IsCommand(queue[Len(queue)])) THEN
           /\ queue' = SubSeq(queue, 1, Len(queue) - 1)
           /\ ended' = ended \o End(<<queue[Len(queue)]>>, "dropped")
           /\ sel' = Return(SelectSeq(<<queue[Len(queue)]>>, IsCommand))
           /\ used' = count
           /\ UNCHANGED <<text, rev, undo, draft, asked, map, progress, work, failures, question>>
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
                 kind |-> IF isEdit THEN entry.kind ELSE "",
                 value |-> IF isEdit THEN entry.value ELSE 0]
    /\ Did("Send", None)
    /\ UNCHANGED <<text, rev, undo, draft, sel, queue, map, progress, work, told, failures, ended,
                   question, used>>

\* findings.ts: isRead. A new Worker that only refused an edit still has to read the text.
Rest(isReady, waiting) == work' = (~(isReady /\ told' /\ waiting = <<>>) \/ Mutant = "Settles")

\* compiler.ts: receive
Read ==
    /\ told' = TRUE
    /\ map' = [rev |-> asked.rev, text |-> asked.text, live |-> asked.live]
    /\ progress' = IF asked.rev = rev THEN "ready" ELSE "reading"
    /\ Rest(asked.rev = rev, queue)
    /\ UNCHANGED <<text, rev, undo, draft, sel, queue, ended>>

\* compiler.ts: changeText. The answer has a change of the text that the Worker had. The edits that
\* wait lose their place with a deleted register.
Take(entry) ==
    LET from == IF Mutant = "OnlyItsValue" THEN asked.text ELSE text
        next == [from EXCEPT ![entry.reg] = IF IsCommand(entry) THEN None ELSE entry.value]
        waiting == SelectSeq(queue, LAMBDA one : one.value # entry.value /\ next[one.reg] # None)
        gone == SelectSeq(queue, LAMBDA one : one.value # entry.value /\ next[one.reg] = None) IN
    /\ told' = TRUE
    /\ text' = next
    /\ rev' = rev + 1
    /\ undo' = IF Mutant = "OneStep" THEN undo ELSE <<text>> \o undo
    /\ queue' = waiting
    /\ ended' = ended \o End(gone, "refused") \o End(<<entry>>, "done")
    /\ map' = IF Mutant = "ReadyIsCurrent" THEN map ELSE [rev |-> rev + 1, text |-> text', live |-> In(text')]
    /\ draft' = IF Mutant = "DraftStays" \/ (draft # NoDraft /\ next[draft.reg] = None)
                THEN NoDraft ELSE draft
    /\ sel' = SelIn(next)
    /\ progress' = "ready"
    /\ Rest(TRUE, waiting)

Answer ==
    /\ Others
    /\ asked # NoRequest
    /\ asked' = NoRequest
    /\ failures' = 0
    /\ LET entry == [reg |-> asked.reg, kind |-> asked.kind, value |-> asked.value]
           isCurrent == asked.rev = rev \/ Mutant = "OnlyItsValue"
           isWaiting == \E index \in 1..Len(queue) : queue[index].value = asked.value IN
       IF asked.reg = None THEN Read
       ELSE IF isCurrent /\ (isWaiting \/ Mutant = "EndsOnce") THEN Take(entry)
       ELSE /\ UNCHANGED told
            /\ Rest(progress = "ready", queue)
            /\ UNCHANGED <<text, rev, undo, draft, sel, queue, map, progress, ended>>
    /\ Did("Answer", None)
    /\ UNCHANGED <<question, used>>

\* compiler.ts: refuse
Crash ==
    /\ Others
    /\ asked # NoRequest
    /\ used.faults < MaxFaults
    /\ used' = [used EXCEPT !.faults = @ + 1]
    /\ asked' = NoRequest
    /\ failures' = failures + 1
    /\ IF failures + 1 < MostFailures THEN UNCHANGED <<draft, sel, queue, progress, work, ended>> ELSE
       /\ work' = FALSE
       /\ progress' = IF progress = "reading" \/ queue = <<>> THEN "stopped" ELSE progress
       /\ queue' = <<>>
       /\ ended' = IF Mutant = "NothingLost" THEN ended ELSE ended \o End(queue, "refused")
       /\ draft' = Returned(queue)
       /\ sel' = IF draft' = draft THEN sel ELSE draft'.reg
    /\ Did("Crash", None)
    /\ UNCHANGED <<text, rev, undo, map, question>>

Next ==
    \/ (\E reg \in Registers : Type(reg)) /\ UNCHANGED told
    \/ (Commit \/ Delete \/ Cancel \/ Undo) /\ UNCHANGED told
    \/ (Write \/ Remove \/ Add) /\ UNCHANGED told
    \/ Send \/ Answer
    \/ (Crash \/ Reload) /\ told' = FALSE
Fairness == WF_vars(Send) /\ WF_vars(Answer)
Spec == Init /\ [][Next]_vars /\ Fairness

----
Values(entries) == {entries[index].value : index \in 1..Len(entries)}
\* Each edit waits, or it ended in one way.
EndsOnce ==
    /\ Cardinality(Values(ended)) = Len(ended)
    /\ Values(ended) \cap Values(queue) = {}
\* "ready" means that the page shows the current text.
ReadyIsCurrent == progress = "ready" => map = [rev |-> rev, text |-> text, live |-> In(text)]
\* The text takes the edits in the order of the user.
InOrder ==
    \A one, other \in 1..Len(ended) :
        one < other /\ ended[one].how = "done" /\ ended[other].how = "done"
        => ended[one].value < ended[other].value
\* An edit goes away only by the user, by a refusal, or into the text.
NothingLost == [][\A value \in Values(queue) : value \in Values(queue') \cup Values(ended')]_vars

IsTaken == Len(ended') > Len(ended) /\ ended'[Len(ended')].how = "done"
\* An edit changes one register, and nothing that the user typed meanwhile.
OnlyItsValue ==
    [][IsTaken => text' = [text EXCEPT ![asked.reg] =
           IF asked.kind = "command" THEN None ELSE ended'[Len(ended')].value]]_vars
\* One step of undo takes it back.
OneStep == [][IsTaken => undo' # <<>> /\ Head(undo') = text /\ Tail(undo') = undo]_vars
\* What the Worker does never changes what stands in a box of a register that is still there.
DraftStays ==
    [][used' = used /\ asked'.rev # asked.rev /\ draft # NoDraft /\ text'[draft.reg] # None
       => draft' = draft]_vars
\* A refused value goes only to the box that it came from.
OwnBox ==
    [][draft'.refused /\ draft' # draft
       => /\ text'[draft'.reg] # None
          /\ \E index \in 1..Len(queue) :
                 queue[index].reg = draft'.reg /\ queue[index].value = draft'.value]_vars
\* The text goes one step back only when nothing newer is on its way.
NewestFirst == [][Len(undo') < Len(undo) => queue = <<>> /\ draft = NoDraft]_vars
\* After Cancel no command waits, so none can still change the text.
CancelDrops == [][used'.cancels # used.cancels => SelectSeq(queue', IsCommand) = <<>>]_vars
\* No edit and no typed value goes with the page without a question.
AsksBefore == [][used'.reloads # used.reloads => question' = (queue # <<>> \/ draft # NoDraft)]_vars
\* When the user stops, no value waits.
Settles == <>[](queue = <<>> /\ asked = NoRequest)
====
