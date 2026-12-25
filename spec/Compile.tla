---- MODULE Compile ----
\* The loop that keeps the map of a document up to date in a Worker, and the one selection that the
\* map and the source share, while the user types, the Worker crashes, hangs or is only slow.
\* A register is its number. Text that comes back after it was removed is a new register.
\* Limit: the model holds no positions. The replay checks them with the real text and library.
EXTENDS Integers, FiniteSets
CONSTANTS MaxEdits, MaxFaults, MaxRetries, Need, Replay, Mutant
VARIABLES
    text,     \* the registers of the document, whether it has an error, and whether it is blank
    rev,      \* the revision of that text
    worker,   \* what the Worker does, and the revision of the text that it holds
    asked,    \* the request in work: its revision, its text, and whether part of a map is enough
    unsent,   \* how many edits the Worker does not know, or None if it has no text yet
    work,     \* whether the current text needs an answer
    failures, \* how often a Worker failed since the last answer, edit or retry
    patience, \* the factor of the time limit
    ended,    \* the revisions that reached a limit, each with the factor of that limit
    map,      \* the shown map: its revision, its registers, and whether it is the one of a blank text
    issues,   \* the revision of the shown errors, and whether there are any
    hasMap,   \* the shown map is one without errors, so a map of a part does not replace it
    progress, \* what the page shows: "reading", "ready" or "stopped"
    sel,      \* the selected register
    late,     \* the request that the last stopped Worker had
    used,     \* counts edits, faults and retries to bound the model
    step      \* the last action, only for a replay
loop == <<worker, asked, unsent, failures, patience, ended, late>>
shown == <<map, issues, hasMap>>
vars == <<text, rev, loop, work, shown, progress, sel, used, step>>

None == -1
MostFailures == IF Mutant = "HealthyNeverStops" THEN 1 ELSE 3
NoRequest == [rev |-> None, regs |-> {}, broken |-> FALSE, blank |-> FALSE, partial |-> FALSE]
Did(name, reg) == step' = IF Replay THEN <<name, reg>> ELSE <<"", None>>

Init ==
    /\ text = [regs |-> {1, 2}, broken |-> FALSE, blank |-> FALSE]
    /\ rev = 0
    /\ worker = [at |-> "none", has |-> None]
    /\ asked = NoRequest
    /\ unsent = None
    /\ work = TRUE
    /\ failures = 0
    /\ patience = 1
    /\ ended = {}
    /\ map = [rev |-> None, regs |-> {}, blank |-> TRUE]
    /\ issues = [rev |-> None, any |-> FALSE]
    /\ hasMap = FALSE
    /\ progress = "reading"
    /\ sel = None
    /\ late = NoRequest
    /\ used = [edits |-> 0, faults |-> 0, retries |-> 0]
    /\ step = <<"Init", None>>

\* The loop sends as soon as it can. The model lets other steps come first, but a replay cannot.
CanSend == work /\ worker.at \in {"none", "idle", "dead"}
Others == ~(Replay /\ CanSend)

----
\* compiler.ts: resume
Resume == failures' = 0 /\ work' = TRUE /\ progress' = "reading"

Edit(next) ==
    /\ Others
    /\ used.edits < MaxEdits
    /\ used' = [used EXCEPT !.edits = @ + 1]
    /\ text' = next
    /\ rev' = rev + 1
    /\ unsent' = IF unsent = None \/ (Mutant = "RightText" /\ ~work) THEN unsent ELSE unsent + 1
    /\ sel' = IF sel \in next.regs \/ Mutant = "SelectedExists" THEN sel ELSE None
    /\ Resume
    /\ UNCHANGED <<worker, asked, patience, ended, late, shown>>

Insert == ~text.blank /\ Edit([text EXCEPT !.regs = @ \cup {rev + 3}]) /\ Did("Insert", rev + 3)
Remove == \E reg \in text.regs : Edit([text EXCEPT !.regs = @ \ {reg}]) /\ Did("Remove", reg)
Break == ~text.broken /\ ~text.blank /\ Edit([text EXCEPT !.broken = TRUE]) /\ Did("Break", None)
\* Blank text has no registers and no errors. A paste brings both.
Clear == ~text.blank /\ Edit([regs |-> {}, broken |-> FALSE, blank |-> TRUE]) /\ Did("Clear", None)
Fill(broken, name) ==
    /\ text.blank
    /\ Edit([regs |-> {rev + 3}, broken |-> broken, blank |-> FALSE])
    /\ Did(name, rev + 3)
Repair == text.broken /\ Edit([text EXCEPT !.broken = FALSE]) /\ Did("Repair", None)

Retry ==
    /\ Others
    /\ progress = "stopped" /\ used.retries < MaxRetries
    /\ used' = [used EXCEPT !.retries = @ + 1]
    /\ Resume
    /\ Did("Retry", None)
    /\ UNCHANGED <<text, rev, worker, asked, unsent, patience, ended, late, shown, sel>>

----
\* compiler.ts: refuse. The Worker ends, and with it each answer that it still has.
Fail(isLimit) ==
    /\ worker' = [at |-> "none", has |-> None]
    /\ asked' = NoRequest
    /\ late' = IF Mutant = "NeverOlder" THEN asked ELSE late
    /\ failures' = failures + 1
    /\ patience' = IF isLimit /\ Mutant # "LimitGrows" THEN patience * 2 ELSE patience
    /\ ended' = IF isLimit THEN ended \cup {<<asked.rev, patience>>} ELSE ended
    /\ LET stops == failures + 1 >= MostFailures /\ Mutant # "FewRestarts" IN
       /\ work' = ~stops
       /\ progress' = IF stops THEN "stopped" ELSE progress
    /\ UNCHANGED <<text, rev, unsent, shown, sel>>

\* compiler.ts: useWorker. A new Worker gets the whole text and an old one the unsent edits.
Send ==
    /\ CanSend
    /\ Did("Send", None)
    /\ UNCHANGED used
    /\ IF worker.at = "dead" THEN Fail(FALSE) ELSE
        /\ worker' = [at |-> "busy", has |-> IF worker.at = "none" THEN rev ELSE worker.has + unsent]
        /\ asked' = [rev |-> rev, regs |-> text.regs, broken |-> text.broken, blank |-> text.blank,
                     partial |-> ~hasMap]
        /\ unsent' = 0
        /\ UNCHANGED <<text, rev, work, failures, patience, ended, late, shown, progress, sel>>

Show(answer) ==
    LET isNewest == answer.rev = rev \/ Mutant = "ReadyIsCurrent" IN
    /\ issues' = [rev |-> answer.rev, any |-> answer.broken]
    /\ LET isMap == ~answer.broken \/ answer.partial IN
       /\ map' = IF isMap THEN [rev |-> answer.rev, regs |-> answer.regs, blank |-> answer.blank] ELSE map
       /\ hasMap' = IF Mutant = "BlankIsNoMap" THEN hasMap \/ ~answer.broken
                    ELSE IF isMap THEN ~answer.broken /\ ~answer.blank ELSE hasMap
    /\ work' = ~(isNewest \/ Mutant = "Settles")
    /\ progress' = IF isNewest THEN "ready" ELSE "reading"
    /\ failures' = 0

\* compiler.ts: receive
Answer ==
    /\ Others
    /\ worker.at = "busy"
    /\ Show(asked)
    /\ worker' = [worker EXCEPT !.at = "idle"]
    /\ asked' = NoRequest
    /\ sel' = IF Mutant = "AnswersKeepSelection" THEN None ELSE sel
    /\ Did("Answer", None)
    /\ UNCHANGED <<text, rev, unsent, patience, ended, late, used>>

\* Only the mutant lets a stopped Worker answer.
AnswerLate ==
    /\ late # NoRequest
    /\ Show(late)
    /\ late' = NoRequest
    /\ Did("AnswerLate", None)
    /\ UNCHANGED <<text, rev, worker, asked, unsent, patience, ended, sel, used>>

\* A Worker that works needs `Need` times the first limit at most.
Timeout ==
    /\ Others
    /\ worker.at = "stuck" \/ (worker.at = "busy" /\ patience < Need)
    /\ Fail(TRUE)
    /\ Did("Timeout", None)
    /\ UNCHANGED used

Fault == Others /\ used.faults < MaxFaults /\ used' = [used EXCEPT !.faults = @ + 1]
Hang ==
    /\ Fault
    /\ worker.at = "busy"
    /\ worker' = [worker EXCEPT !.at = "stuck"]
    /\ Did("Hang", None)
    /\ UNCHANGED <<text, rev, asked, unsent, failures, patience, ended, late, work, shown, progress, sel>>
Crash == Fault /\ worker.at \in {"busy", "stuck"} /\ Fail(FALSE) /\ Did("Crash", None)
\* The loop hears of a crash between two requests when it sends the next one.
CrashIdle ==
    /\ Fault
    /\ worker.at = "idle"
    /\ worker' = [worker EXCEPT !.at = "dead"]
    /\ Did("CrashIdle", None)
    /\ UNCHANGED <<text, rev, asked, unsent, failures, patience, ended, late, work, shown, progress, sel>>

----
\* cursor.ts: select and selectAt. A register that only one side has cannot be selected.
Select(reg, name) ==
    /\ Others
    /\ sel' = IF reg \in map.regs \cap text.regs THEN reg ELSE sel
    /\ Did(name, reg)
    /\ UNCHANGED <<text, rev, loop, work, shown, progress, used>>
SelectInMap == \E reg \in map.regs : Select(reg, "SelectInMap")
SelectInSource == \E reg \in text.regs : Select(reg, "SelectInSource")

Next ==
    \/ Insert \/ Remove \/ Break \/ Repair \/ Retry
    \/ Clear \/ Fill(FALSE, "Fill") \/ Fill(TRUE, "FillBroken")
    \/ Send \/ Answer \/ AnswerLate \/ Timeout \/ Hang \/ Crash \/ CrashIdle
    \/ SelectInMap \/ SelectInSource
\* The loop goes on, and each request ends by an answer or by its limit.
Fairness == WF_vars(Send) /\ WF_vars(Answer \/ Timeout)
Spec == Init /\ [][Next]_vars /\ Fairness

----
\* The Worker reads the text of the revision that its answer will name.
RightText == worker.at \in {"busy", "stuck"} => worker.has = asked.rev
\* "ready" means that the page shows the current text, or its errors beside the last good map.
ReadyIsCurrent ==
    progress = "ready" => /\ issues = [rev |-> rev, any |-> text.broken]
                          /\ text.broken \/ map = [rev |-> rev, regs |-> text.regs, blank |-> text.blank]
\* A page without registers says "ready" only for a text without any.
BlankIsNoMap == progress = "ready" => map.blank = text.blank
\* No text gets a limit twice that was too short for it.
LimitGrows == worker.at \in {"busy", "stuck"} => <<asked.rev, patience>> \notin ended
\* A text that breaks each Worker does not start Workers without an end.
FewRestarts == failures <= 3 /\ (failures = 3 => progress = "stopped")
\* A slow computer is not a fault.
HealthyNeverStops == used.faults = 0 => progress # "stopped"
SelectedExists == sel # None => sel \in text.regs

NeverOlder == [][map'.rev >= map.rev /\ issues'.rev >= issues.rev]_vars
AnswersKeepSelection == [][issues'.rev # issues.rev => sel' = sel]_vars
\* When the user stops, the page comes to rest.
Settles == <>[](progress # "reading")
====
