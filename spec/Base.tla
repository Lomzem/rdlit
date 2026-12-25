---- MODULE Base ----
\* How src/features/base reads a version while git changes the repository.
\* Each request asks once. The second one can meet the views that the first one left behind.
\* A revision is a commit with its text. HEAD names one branch, and a commit makes the next one.
\* The model takes one object per revision. A tree or a blob moves between files like a commit.
\* It assumes that git replaces a ref file in one step, and that a hash finds each damage.
EXTENDS Integers, FiniteSets, TLC
CONSTANTS Requests, MaxCommits, MaxRepacks, MaxFaults, MaxAttempts, Mutant
VARIABLES
    ref,        \* the branch on disk: its loose file, and its line in packed-refs
    loose,      \* the revisions in loose object files
    packs,      \* pack number -> the revisions in it, for the packs on disk
    gone,       \* the revisions that the repository lost
    repack,     \* the step of git repack: "idle", "written" or "deleted"
    permission, \* of the folder
    alive,      \* the Worker runs
    views,      \* view number -> the packs of its last look, and those it holds in memory
    current,    \* the view that a new read takes
    asked,      \* request -> its state, see Idle
    used,       \* counts commits, repacks and faults to bound the model
    \* What was true at any time since a request started, to judge its answer:
    named, lacked, moved, closed, crashed
disk == <<ref, loose, packs, gone, repack>>
worker == <<alive, views, current>>
truth == <<named, lacked, moved, closed, crashed>>
vars == <<disk, permission, worker, asked, used, truth>>

None == -1
Same == Permutations(Requests)
Revisions == 0..MaxCommits

Empty == [n \in {} |-> {}]
Idle == [at |-> "idle", check |-> FALSE, base |-> None, packed |-> None, revision |-> None,
         view |-> None, attempt |-> 0, outcome |-> "none"]
Head == IF ref.loose # None THEN ref.loose ELSE ref.packed
InPacks(ps) == UNION {ps[n] : n \in DOMAIN ps}
Working(r) == asked[r].at \notin {"idle", "done"}
\* Truth is only noted for the requests that run.
Noted(old, new) == [r \in Requests |-> IF Working(r) THEN new[r] ELSE old[r]]

Init ==
    /\ ref = [loose |-> 0, packed |-> None]
    /\ loose = {0}
    /\ packs = Empty
    /\ gone = {}
    /\ repack = "idle"
    /\ permission = "granted"
    /\ alive = TRUE
    /\ views = [v \in {0} |-> [looked |-> FALSE, look |-> {}, memory |-> {}]]
    /\ current = 0
    /\ asked = [r \in Requests |-> Idle]
    /\ used = [commits |-> 0, repacks |-> 0, faults |-> 0]
    /\ named = [r \in Requests |-> {}]
    /\ lacked = [r \in Requests |-> {}]
    /\ moved = [r \in Requests |-> FALSE]
    /\ closed = [r \in Requests |-> {}]
    /\ crashed = [r \in Requests |-> FALSE]

----
\* Git and the user, outside the app
Commit ==
    /\ used.commits < MaxCommits
    /\ LET next == used.commits + 1 IN
       /\ loose' = loose \cup {next}
       /\ ref' = [ref EXCEPT !.loose = next]
       /\ used' = [used EXCEPT !.commits = next]
       /\ named' = Noted(named, [r \in Requests |-> named[r] \cup {next}])
    /\ UNCHANGED <<packs, gone, repack, permission, worker, asked, lacked, moved, closed, crashed>>

\* git pack-refs writes the packed value first and then deletes the loose file.
PackRef ==
    /\ ref.loose # None /\ ref.packed # ref.loose
    /\ ref' = [ref EXCEPT !.packed = ref.loose]
    /\ UNCHANGED <<loose, packs, gone, repack, permission, worker, asked, used, truth>>
PruneRef ==
    /\ ref.loose # None /\ ref.packed = ref.loose
    /\ ref' = [ref EXCEPT !.loose = None]
    /\ UNCHANGED <<loose, packs, gone, repack, permission, worker, asked, used, truth>>

\* git repack -ad writes the new pack, then deletes the old packs, then the loose objects.
WritePack ==
    /\ repack = "idle" /\ used.repacks < MaxRepacks
    /\ packs' = [n \in DOMAIN packs \cup {used.repacks + 1} |->
                    IF n \in DOMAIN packs THEN packs[n] ELSE (loose \cup InPacks(packs)) \ gone]
    /\ repack' = "written"
    /\ used' = [used EXCEPT !.repacks = @ + 1]
    /\ moved' = Noted(moved, [r \in Requests |-> TRUE])
    /\ UNCHANGED <<ref, loose, gone, permission, worker, asked, named, lacked, closed, crashed>>
DeletePacks ==
    /\ repack = "written"
    /\ packs' = [n \in {used.repacks} |-> packs[n]]
    /\ repack' = "deleted"
    /\ moved' = Noted(moved, [r \in Requests |-> TRUE])
    /\ UNCHANGED <<ref, loose, gone, permission, worker, asked, used, named, lacked, closed, crashed>>
PruneLoose ==
    /\ repack = "deleted"
    /\ loose' = loose \ InPacks(packs)
    /\ repack' = "idle"
    /\ UNCHANGED <<ref, packs, gone, permission, worker, asked, used, truth>>

Fault == used.faults < MaxFaults /\ used' = [used EXCEPT !.faults = @ + 1]
\* An object is damaged or deleted.
Lose(revision) ==
    /\ Fault
    /\ revision <= used.commits /\ revision \notin gone
    /\ gone' = gone \cup {revision}
    /\ loose' = loose \ {revision}
    /\ packs' = [n \in DOMAIN packs |-> packs[n] \ {revision}]
    /\ lacked' = Noted(lacked, [r \in Requests |-> lacked[r] \cup {revision}])
    /\ UNCHANGED <<ref, repack, permission, worker, asked, named, moved, closed, crashed>>
Withdraw(state) ==
    /\ Fault
    /\ permission = "granted"
    /\ permission' = state
    /\ closed' = Noted(closed, [r \in Requests |-> closed[r] \cup {state}])
    /\ UNCHANGED <<disk, worker, asked, named, lacked, moved, crashed>>
\* repository.ts: allow, in a click
Allow ==
    /\ permission = "prompt"
    /\ permission' = "granted"
    /\ UNCHANGED <<disk, worker, asked, used, truth>>
\* connection.ts: close answers each waiting question.
Crash ==
    /\ Fault
    /\ alive
    /\ alive' = FALSE
    /\ crashed' = Noted(crashed, [r \in Requests |-> TRUE])
    /\ asked' = [r \in Requests |->
        IF Working(r) /\ Mutant # "EachEnds" THEN [asked[r] EXCEPT !.at = "done", !.outcome = "failed"]
        ELSE asked[r]]
    /\ UNCHANGED <<disk, permission, views, current, named, lacked, moved, closed>>

----
\* The app. A question starts the Worker if there is none.
FreshView == [looked |-> FALSE, look |-> {}, memory |-> {}]
Ask(r, check, base) ==
    /\ asked[r].at = "idle"
    /\ asked' = [asked EXCEPT ![r] = [Idle EXCEPT !.at = "ref", !.check = check, !.base = base]]
    /\ alive' = TRUE
    /\ views' = IF alive THEN views ELSE [v \in {0} |-> FreshView]
    /\ current' = IF alive THEN current ELSE 0
    /\ named' = [named EXCEPT ![r] = {Head}]
    /\ lacked' = [lacked EXCEPT ![r] = gone]
    /\ moved' = [moved EXCEPT ![r] = FALSE]
    /\ closed' = [closed EXCEPT ![r] = IF permission = "granted" THEN {} ELSE {permission}]
    /\ crashed' = [crashed EXCEPT ![r] = FALSE]
    /\ UNCHANGED <<disk, permission, used>>

Answer(r, outcome) == [asked EXCEPT ![r] = [@ EXCEPT !.at = "done", !.outcome = outcome]]
Runs(r, at) == alive /\ asked[r].at = at
\* Each file access fails when the folder is closed. The page then asks for the exact state.
Refused(r) ==
    /\ alive /\ asked[r].at \in {"ref", "packed", "loose", "list", "pack", "look"}
    /\ permission # "granted"
    /\ asked' = Answer(r, IF Mutant = "ReasonIsTrue" THEN "missing" ELSE permission)
    /\ UNCHANGED <<disk, permission, worker, used, truth>>
Reads(r, at) == Runs(r, at) /\ permission = "granted"

Resolved(r, revision) ==
    IF asked[r].check
    THEN Answer(r, IF revision = asked[r].base \/ Mutant = "NoticesChange" THEN "same" ELSE "other")
    ELSE [asked EXCEPT ![r] = [@ EXCEPT !.at = "object", !.revision = revision]]
\* refs.ts: resolve reads the loose file, and packed-refs only if there is none.
ReadRef(r) ==
    /\ Reads(r, "ref")
    /\ asked' = IF Mutant = "NeverWrong"
                THEN [asked EXCEPT ![r] = [@ EXCEPT !.at = "packed", !.packed = ref.packed]]
                ELSE IF ref.loose # None THEN Resolved(r, ref.loose)
                ELSE [asked EXCEPT ![r] = [@ EXCEPT !.at = "packed"]]
    /\ UNCHANGED <<disk, permission, worker, used, truth>>
ReadPackedRef(r) ==
    /\ Reads(r, "packed")
    /\ asked' = IF Mutant = "NeverWrong"
                THEN Resolved(r, IF ref.loose # None THEN ref.loose ELSE asked[r].packed)
                ELSE Resolved(r, ref.packed)
    /\ UNCHANGED <<disk, permission, worker, used, truth>>

\* objects.ts: #settled takes the view. The library first looks at the packs in memory.
TakeView(r) ==
    /\ Runs(r, "object")
    /\ LET known == asked[r].revision \in views[current].memory IN
       asked' = IF known THEN Answer(r, "text")
                ELSE [asked EXCEPT ![r] = [@ EXCEPT !.at = "loose", !.view = current]]
    /\ UNCHANGED <<disk, permission, worker, used, truth>>
ReadLoose(r) ==
    /\ Reads(r, "loose")
    /\ asked' = IF asked[r].revision \in loose THEN Answer(r, "text")
                ELSE [asked EXCEPT ![r].at = "list"]
    /\ UNCHANGED <<disk, permission, worker, used, truth>>
ListPacks(r) ==
    /\ Reads(r, "list")
    /\ views' = [views EXCEPT ![asked[r].view] = [@ EXCEPT !.looked = TRUE, !.look = DOMAIN packs]]
    /\ asked' = [asked EXCEPT ![r].at = "pack"]
    /\ UNCHANGED <<disk, permission, alive, current, used, truth>>
ReadPack(r) ==
    /\ Reads(r, "pack")
    /\ LET q == asked[r]
           there == views[q.view].look \cap DOMAIN packs
           held == UNION {packs[n] : n \in there}
       IN /\ views' = [views EXCEPT ![q.view].memory = @ \cup held]
          /\ asked' = IF q.revision \in held THEN Answer(r, "text")
                      ELSE [asked EXCEPT ![r].at = "renew"]
    /\ UNCHANGED <<disk, permission, alive, current, used, truth>>
Renew(r) ==
    /\ Runs(r, "renew")
    /\ LET q == asked[r]
           next == Cardinality(DOMAIN views) IN
       /\ IF current = q.view
          THEN /\ views' = [v \in DOMAIN views \cup {next} |->
                               IF v = next THEN FreshView ELSE views[v]]
               /\ current' = next
          ELSE UNCHANGED <<views, current>>
       /\ asked' = [asked EXCEPT ![r].at = "look"]
    /\ UNCHANGED <<disk, permission, alive, used, truth>>
\* The reason stands if the packs are those of the look before the failure.
Look(r) ==
    /\ Reads(r, "look")
    /\ LET q == asked[r]
           view == views[current]
           look == IF view.looked THEN view.look ELSE DOMAIN packs
           settled == Mutant = "MissingIsTrue" \/ (q.attempt > 0 /\ look = views[q.view].look)
       IN /\ views' = [views EXCEPT ![current] = [@ EXCEPT !.looked = TRUE, !.look = look]]
          /\ asked' = IF settled THEN Answer(r, "missing")
                      ELSE IF q.attempt + 1 = MaxAttempts \/ Mutant = "ChangedIsTrue"
                      THEN Answer(r, "changed")
                      ELSE [asked EXCEPT ![r] = [@ EXCEPT !.at = "loose", !.view = current,
                                                          !.attempt = @ + 1]]
    /\ UNCHANGED <<disk, permission, alive, current, used, truth>>

\* After the last answer nothing can break a rule any more.
Outside == (\E r \in Requests : asked[r].at # "done") /\
    \/ Commit \/ PackRef \/ PruneRef \/ WritePack \/ DeletePacks \/ PruneLoose
    \/ \E revision \in Revisions : Lose(revision)
    \/ \E state \in {"prompt", "denied"} : Withdraw(state)
    \/ Allow \/ Crash
Caller(r) ==
    \/ Ask(r, FALSE, None)
    \/ \E base \in 0..used.commits : Ask(r, TRUE, base)
Work(r) ==
    \/ Refused(r) \/ ReadRef(r) \/ ReadPackedRef(r) \/ TakeView(r) \/ ReadLoose(r)
    \/ ListPacks(r) \/ ReadPack(r) \/ Renew(r) \/ Look(r)
Next == Outside \/ \E r \in Requests : Caller(r) \/ Work(r)
Spec == Init /\ [][Next]_vars /\ \A r \in Requests : WF_vars(Work(r))

----
Got(r, outcomes) == asked[r].at = "done" /\ asked[r].outcome \in outcomes
\* A text belongs to a commit that HEAD named during the request.
NeverWrong == \A r \in Requests : Got(r, {"text"}) => asked[r].revision \in named[r]
\* The caller learns of each new commit, and only of a real one.
NoticesChange == \A r \in Requests :
    /\ Got(r, {"same"}) => asked[r].base \in named[r]
    /\ Got(r, {"other"}) => named[r] # {asked[r].base}
\* git repack alone never makes an object look missing.
MissingIsTrue == \A r \in Requests : Got(r, {"missing"}) /\ closed[r] = {}
    => asked[r].revision \in lacked[r]
ChangedIsTrue == \A r \in Requests : Got(r, {"changed"}) => moved[r]
ReasonIsTrue == \A r \in Requests :
    /\ Got(r, {"prompt", "denied"}) => asked[r].outcome \in closed[r]
    /\ Got(r, {"missing"}) => asked[r].revision # None
    /\ Got(r, {"failed"}) => crashed[r]
EachEnds == \A r \in Requests : asked[r].at = "ref" ~> asked[r].at = "done"
====
