---- MODULE Changes ----
\* The comparison of the document with older texts. The page and its Worker know each map and each
\* older text by a number. The user types, chooses other texts, takes a difference back, and the
\* Worker crashes, also while an edit of the map waits.
\* A text is one value. That of an older text is its place in the order of the choices. That of the
\* document is above 10 if the user typed it, and above 50 if an edit of the map wrote it.
\* Limit: an older text has no errors, and the text gets none while an edit waits. What a comparison
\* tells, and what takes a difference back, have their own tests.
EXTENDS Integers, Sequences, FiniteSets
CONSTANTS MaxTyped, MaxBases, MaxEdits, MaxFaults, Replay, Mutant
VARIABLES
    text,     \* the value of the document, its revision, and whether it has an error
    want,     \* the older texts that the user compares with
    chosen,   \* how many older texts the user chose until now
    sent,     \* the older texts that the Worker in use has
    fails,    \* how often a Worker failed on each older text
    cmp,      \* the two values of the comparison that the page shows for each older text
    queue,    \* the edits that the text does not have yet. A revert has the numbers of its comparison
    page,     \* the shown map: its number in the Worker in use, and its value
    progress, \* what the page shows: "reading", "ready" or "stopped"
    needs,    \* whether the text or an edit waits for an answer
    open,     \* whether the loop has something to do
    failures, \* how often a Worker failed on the text since the last answer or edit
    count,    \* the number of the last map that the page asked for
    worker,   \* whether it told about a text, its maps, its older texts, what it compared, and the
              \* number of its last map
    asked,    \* the request in work
    undone,   \* the comparison that the user saw at a revert, and the one that the Worker took
    used,     \* counts what the user and the Worker do, to bound the model
    step      \* the last action, only for a replay
vars == <<text, want, chosen, sent, fails, cmp, queue, page, progress, needs, open, failures, count,
          worker, asked, undone, used, step>>

None == -1
Bases == 1..MaxBases
MostFailures == 3
MostOnBase == 2
Nothing == [val |-> None, base |-> None]
NoRequest == [kind |-> "none", rev |-> None, val |-> None, broken |-> FALSE, base |-> None,
              edit |-> 0, map |-> None, number |-> None, bases |-> {}]
NoWorker == [at |-> "none", isRead |-> FALSE, maps |-> {}, bases |-> {}, rows |-> {}, last |-> 0]
Did(name, with) == step' = IF Replay THEN <<name, with>> ELSE <<"", {}>>
\* The number of an older text. The mutant gives a new one the number of the one before.
Number(base) == IF Mutant = "RightPair" THEN 1 ELSE base

Init ==
    /\ text = [val |-> 10, rev |-> 0, broken |-> FALSE]
    /\ want = {}
    /\ chosen = 0
    /\ sent = {}
    /\ fails = [base \in Bases |-> 0]
    /\ cmp = [base \in Bases |-> Nothing]
    /\ queue = <<>>
    /\ page = [map |-> 1, val |-> 10]
    /\ progress = "ready"
    /\ needs = FALSE
    /\ open = FALSE
    /\ failures = 0
    /\ count = 1
    /\ worker = [NoWorker EXCEPT !.at = "idle", !.isRead = TRUE, !.maps = {[number |-> 1, val |-> 10]}, !.last = 1]
    /\ asked = NoRequest
    /\ undone = [saw |-> Nothing, did |-> Nothing]
    /\ used = [typed |-> 0, edits |-> 0, faults |-> 0]
    /\ step = <<"Init", {}>>

\* The loop sends as soon as it can. The model lets other steps come first, but a replay cannot.
CanSend == open /\ worker.at \in {"none", "idle", "dead"}
Others == ~(Replay /\ CanSend)
\* bases.ts: next
Waiting(had, failed, wanted) == {base \in wanted : base \notin had /\ failed[base] < MostOnBase}

----
\* The user.
Type(broken, name) ==
    /\ Others
    /\ used.typed < MaxTyped
    /\ broken => queue = <<>>
    /\ used' = [used EXCEPT !.typed = @ + 1]
    /\ text' = [val |-> 11 + used.typed, rev |-> text.rev + 1, broken |-> broken]
    /\ needs' = TRUE /\ open' = TRUE /\ failures' = 0 /\ progress' = "reading"
    /\ Did(name, {})
    /\ UNCHANGED <<want, chosen, sent, fails, cmp, queue, page, worker, asked, undone>>

\* compiler.ts: compareWith. The user keeps some of the older texts and adds one.
Choose == \E kept \in SUBSET want :
    /\ Others
    /\ chosen < MaxBases
    /\ Mutant = "RightPair" => kept = {}
    /\ chosen' = chosen + 1
    /\ want' = kept \cup {chosen + 1}
    /\ sent' = sent \cap want'
    /\ cmp' = [base \in Bases |-> IF base \in want' THEN cmp[base] ELSE Nothing]
    /\ open' = (open \/ progress # "stopped")
    /\ Did("Choose", want')
    /\ UNCHANGED <<text, fails, queue, page, progress, needs, failures, worker, asked, undone, used>>

Ask(entry) ==
    /\ Others
    /\ used.edits < MaxEdits
    /\ ~text.broken
    /\ used' = [used EXCEPT !.edits = @ + 1]
    /\ queue' = Append(queue, [entry EXCEPT !.id = used.edits + 1])
    /\ needs' = TRUE /\ open' = TRUE /\ failures' = 0
    /\ UNCHANGED <<text, want, chosen, sent, fails, cmp, page, progress, worker, asked, undone>>
Edit == Ask([id |-> 0, map |-> None, base |-> None, saw |-> Nothing]) /\ Did("Edit", {})
\* undoing.svelte.ts: revert. The page shows the comparison and names its two numbers. `map` stays in
\* the comparison also when the Worker that made it is gone.
Revert == \E base \in want :
    /\ cmp[base] # Nothing /\ cmp[base].val # base
    /\ Ask([id |-> 0, map |-> cmp[base].map, base |-> Number(base), saw |-> [val |-> cmp[base].val, base |-> base]])
    /\ Did("Revert", {base})

----
\* compiler.ts: refuse
Fail(kind, base) ==
    /\ worker' = NoWorker
    /\ asked' = NoRequest
    /\ sent' = {}
    /\ IF kind = "base" THEN
           /\ fails' = [fails EXCEPT ![base] = @ + 1]
           /\ cmp' = [cmp EXCEPT ![base] = IF fails[base] + 1 >= MostOnBase THEN Nothing ELSE @]
           /\ UNCHANGED <<failures, open, progress, queue>>
       ELSE
           /\ LET stops == failures + 1 >= MostFailures
                  isEdit == progress = "ready" /\ queue # <<>>
                  goesOn == isEdit /\ Waiting(sent, fails, want) # {} IN
              /\ failures' = IF stops /\ goesOn THEN 0 ELSE failures + 1
              /\ open' = (~stops \/ goesOn)
              /\ progress' = IF stops /\ ~isEdit THEN "stopped" ELSE progress
              /\ queue' = IF stops THEN <<>> ELSE queue
           /\ UNCHANGED <<fails, cmp>>
    /\ UNCHANGED <<text, want, chosen, page, needs, undone>>

\* compiler.ts: useWorker. A new Worker reads the text first, and the page knows none of its maps.
Send ==
    /\ CanSend
    /\ Did("Send", {})
    /\ LET isNew == worker.at = "none"
           had == IF isNew THEN {} ELSE sent
           map == IF isNew THEN None ELSE page.map
           waiting == Waiting(had, fails, want)
           isText == isNew \/ needs
           base == CHOOSE one \in waiting : \A other \in waiting : one <= other
           known == IF isText THEN had ELSE had \cup {base} IN
       IF worker.at = "dead" THEN Fail(IF isText THEN "text" ELSE "base", base) /\ UNCHANGED <<count, used>> ELSE
       /\ asked' = [kind |-> IF isText THEN "text" ELSE "base", rev |-> text.rev, val |-> text.val,
                    broken |-> text.broken, base |-> IF isText THEN None ELSE base,
                    edit |-> IF isText /\ queue # <<>> THEN queue[1].id ELSE 0,
                    map |-> map, bases |-> {Number(one) : one \in known},
                    \* The page counts. With the mutant, each Worker does.
                    number |-> IF Mutant = "RightRevert" THEN worker.last + 1 ELSE count + 1]
       \* The mutant asks without an end, and TLC needs a finite number of states.
       /\ count' = IF isText /\ Mutant # "Settles" THEN count + 1 ELSE count
       /\ worker' = [worker EXCEPT !.at = "busy"]
       /\ sent' = known
       /\ page' = [page EXCEPT !.map = map]
       /\ needs' = (needs \/ isNew)
       /\ UNCHANGED <<text, want, chosen, fails, cmp, queue, progress, open, failures, undone, used>>

\* versions.ts: keep
Kept == [worker EXCEPT !.at = "idle",
                       !.maps = {map \in @ : map.number = asked.map},
                       !.rows = {row \in @ : row.map = asked.map},
                       !.bases = {base \in @ : base.number \in asked.bases}]
\* versions.ts: show
Shows(val) ==
    LET number == asked.number IN
    [Kept EXCEPT !.last = number,
                 !.maps = @ \cup {[number |-> number, val |-> val]},
                 !.rows = @ \cup {[map |-> number, base |-> base.number] : base \in Kept.bases}]
\* bases.ts: compare. An older text that the Worker does not have loses its comparison.
Compared(val) ==
    [base \in Bases |->
        LET found == {one \in Kept.bases : one.number = Number(base)} IN
        IF base \in want /\ found # {}
        THEN [map |-> asked.number, val |-> val, base |-> (CHOOSE one \in found : TRUE).base]
        ELSE Nothing]

\* findings.ts: isRead. A new Worker that only refused an edit has no map to compare.
Rest(waits, isReady, had) ==
    /\ needs' = (waits # <<>> \/ ~isReady \/ ~(worker'.isRead \/ Mutant = "AllCompared"))
    /\ open' = (needs' \/ Waiting(had, fails, want) # {})

\* compiler.ts: readText, without an edit
AnswerText ==
    LET isCurrent == asked.rev = text.rev IN
    /\ asked.edit = 0
    /\ worker' = [(IF asked.broken THEN Kept ELSE Shows(asked.val)) EXCEPT
                      !.isRead = @ \/ ~asked.broken \/ Mutant # "Settles"]
    /\ page' = IF asked.broken THEN page ELSE [map |-> asked.number, val |-> asked.val]
    /\ cmp' = IF asked.broken THEN cmp ELSE Compared(asked.val)
    /\ progress' = IF isCurrent THEN "ready" ELSE "reading"
    /\ Rest(queue, isCurrent, sent)
    /\ UNCHANGED <<text, queue, undone>>

\* compiler.ts: readText, with the first edit of the queue. An answer for an older text does nothing.
AnswerEdit ==
    LET entry == queue[1]
        isEdit == entry.map = None
        \* versions.ts: undo
        isFound == /\ [map |-> entry.map, base |-> entry.base] \in Kept.rows
                   /\ \E base \in Kept.bases : base.number = entry.base
        isCurrent == asked.rev = text.rev
        val == IF isEdit THEN 50 + entry.id ELSE entry.base IN
    /\ asked.edit # 0
    /\ worker' = [(IF isEdit \/ isFound THEN Shows(val) ELSE Kept) EXCEPT
                      !.isRead = @ \/ (isCurrent /\ (isEdit \/ isFound))]
    /\ IF ~isCurrent THEN
           /\ Rest(queue, FALSE, sent)
           /\ UNCHANGED <<text, queue, page, cmp, progress, undone>>
       ELSE IF ~isEdit /\ ~isFound THEN
           /\ queue' = Tail(queue)
           /\ Rest(queue', progress = "ready", sent)
           /\ UNCHANGED <<text, page, cmp, progress, undone>>
       ELSE
           /\ text' = [text EXCEPT !.val = val, !.rev = @ + 1]
           /\ queue' = Tail(queue)
           /\ page' = [map |-> asked.number, val |-> val]
           /\ cmp' = Compared(val)
           /\ progress' = "ready"
           /\ undone' = IF isEdit THEN undone ELSE
                  [saw |-> entry.saw,
                   did |-> [val |-> (CHOOSE map \in Kept.maps : map.number = entry.map).val,
                            base |-> (CHOOSE base \in Kept.bases : base.number = entry.base).base]]
           /\ Rest(queue', TRUE, sent)

\* versions.ts: add, and bases.ts: receive
AnswerBase ==
    LET number == Number(asked.base)
        isMapThere == Kept.maps # {}
        wanted == {base \in want : Number(base) = number} IN
    /\ worker' = [Kept EXCEPT !.bases = {one \in @ : one.number # number} \cup {[number |-> number, base |-> asked.base]},
                              !.rows = IF isMapThere THEN @ \cup {[map |-> asked.map, base |-> number]} ELSE @]
    /\ cmp' = [base \in Bases |->
                  IF base \notin wanted THEN cmp[base]
                  ELSE IF isMapThere THEN [map |-> asked.map, val |-> page.val, base |-> asked.base]
                  ELSE Nothing]
    /\ Rest(queue, ~needs, sent)
    /\ UNCHANGED <<text, queue, page, progress, undone>>

Answer ==
    /\ Others
    /\ worker.at = "busy"
    /\ asked' = NoRequest
    /\ failures' = IF asked.kind = "base" THEN failures ELSE 0
    /\ IF asked.kind = "base" THEN AnswerBase ELSE AnswerText \/ AnswerEdit
    /\ fails' = IF asked.kind = "base" THEN [fails EXCEPT ![asked.base] = 0] ELSE fails
    /\ Did("Answer", {})
    /\ UNCHANGED <<want, chosen, sent, count, used>>

Fault == Others /\ used.faults < MaxFaults /\ used' = [used EXCEPT !.faults = @ + 1]
Crash == Fault /\ worker.at = "busy" /\ Fail(asked.kind, asked.base) /\ Did("Crash", {})
\* The loop hears of a crash between two requests when it sends the next one.
CrashIdle ==
    /\ Fault
    /\ worker.at = "idle"
    /\ worker' = [worker EXCEPT !.at = "dead"]
    /\ Did("CrashIdle", {})
    /\ UNCHANGED <<text, want, chosen, sent, fails, cmp, queue, page, progress, needs, open, failures,
                   asked, undone>>

Next ==
    \/ (Type(FALSE, "Type") \/ Type(TRUE, "Break") \/ Choose \/ Edit \/ Revert) /\ UNCHANGED count
    \/ Send \/ Answer
    \/ (Crash \/ CrashIdle) /\ UNCHANGED count
Spec == Init /\ [][Next]_vars /\ WF_vars(Send) /\ WF_vars(Answer)

----
\* Each comparison is the one of the shown map with its own older text. An old answer of the Worker
\* does not appear for a new older text, and a new map does not keep the comparison of an old one.
RightPair == \A base \in want :
    cmp[base] # Nothing => cmp[base].val = page.val /\ cmp[base].base = base
\* A revert takes back what the user saw, and not a difference that has the same numbers.
RightRevert == undone.saw = undone.did
\* When the loop has nothing to do, each older text has its comparison or tells why not.
AllCompared ==
    ~open /\ progress = "ready" /\ ~text.broken =>
        \A base \in want : cmp[base] # Nothing \/ fails[base] >= MostOnBase
\* A text with an error has no map, and the loop comes to rest all the same.
Settles == <>[](~open)
====
