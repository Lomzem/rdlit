---- MODULE Base ----
\* How src/features/base reads a version while git changes the repository.
\* Each request asks once. The second one can meet the view that the first one left behind.
\* A revision is a commit with its text. HEAD names one branch, and a commit makes the next one.
\* The model takes one object per revision. A tree or a blob moves between files like a commit.
\* It assumes that git replaces a ref file in one step, and that a hash finds each damage.
\* A new pack can have the name of an old one. Only its stamp (size and time) is always new.
\* The browser refuses to read a file that git replaced or deleted after the file was opened.
EXTENDS Integers, FiniteSets, TLC
CONSTANTS Requests, Names, MaxCommits, MaxRepacks, MaxFaults, MaxStops, MaxAttempts, Mutant
VARIABLES
    ref,        \* the branch on disk: its loose file, and its line in packed-refs
    loose,      \* the revisions in loose object files
    packs,      \* name -> the stamp and the revisions of a pack on disk
    gone,       \* the revisions that the repository lost
    repack,     \* the step of git repack: "idle", "written" or "deleted"
    permission, \* of the folder
    alive,      \* the Worker runs
    memory,     \* the revisions in the packs that the newest view holds in memory
    asked,      \* request -> its state, see Idle
    used,       \* counts commits, repacks and faults to bound the model
    \* What was true at any time since a request started, to judge its answer:
    named, lacked, moved, closed, crashed
disk == <<ref, loose, packs, gone, repack>>
worker == <<alive, memory>>
truth == <<named, lacked, moved, closed, crashed>>
vars == <<disk, permission, worker, asked, used, truth>>

None == -1
Same == Permutations(Requests) \cup Permutations(Names)
Revisions == 0..MaxCommits

Unlisted == {None}
NoLook == <<FALSE, {<<None, 0>>}>>
\* `at` is the step of the Worker. `seen`: its look found a loose object. `mine`: the request uses the newest view. `listed`: the names of
\* the packs that it knows. `before`: its last look. `touched`: git changed files since then.
\* `stop`: the way of the message that the caller waits no more.
Idle == [at |-> "idle", check |-> FALSE, base |-> None, packed |-> None, revision |-> None,
         seen |-> FALSE, mine |-> FALSE, listed |-> Unlisted, before |-> NoLook, touched |-> FALSE,
         attempt |-> 0, stop |-> "none", outcome |-> "none"]
Head == IF ref.loose # None THEN ref.loose ELSE ref.packed
InPacks(ps) == UNION {ps[n].holds : n \in DOMAIN ps}
Working(r) == asked[r].at \notin {"idle", "done", "stopped"}
\* Truth is only noted for the requests that run.
Noted(old, new) == [r \in Requests |-> IF Working(r) THEN new[r] ELSE old[r]]
\* An ended request keeps only what the rules ask about.
Ended(r, at, outcome) ==
    LET q == asked[r] IN
    [Idle EXCEPT !.at = at, !.outcome = outcome, !.check = q.check, !.base = q.base,
                 !.revision = q.revision, !.stop = q.stop]
Answer(r, outcome) == [asked EXCEPT ![r] = Ended(r, "done", outcome)]
\* Git changed the places of the objects. A request can have one of the replaced files open.
Touched ==
    /\ asked' = [r \in Requests |->
        IF /\ Working(r)
           /\ \/ asked[r].revision \in loose \ loose'
              \/ \E n \in DOMAIN packs : n \notin DOMAIN packs' \/ packs'[n] # packs[n]
        THEN [asked[r] EXCEPT !.touched = TRUE] ELSE asked[r]]
    /\ moved' = Noted(moved, [r \in Requests |-> TRUE])

Init ==
    /\ ref = [loose |-> 0, packed |-> None]
    /\ loose = {0}
    /\ packs = [n \in {} |-> [stamp |-> 0, holds |-> {}]]
    /\ gone = {}
    /\ repack = "idle"
    /\ permission = "granted"
    /\ alive = TRUE
    /\ memory = {}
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
    /\ \E name \in Names :
        packs' = [n \in DOMAIN packs \cup {name} |->
            IF n # name THEN packs[n]
            ELSE [stamp |-> used.repacks + 1, holds |-> (loose \cup InPacks(packs)) \ gone]]
    /\ repack' = "written"
    /\ used' = [used EXCEPT !.repacks = @ + 1]
    /\ UNCHANGED loose
    /\ Touched
    /\ UNCHANGED <<ref, gone, permission, worker, named, lacked, closed, crashed>>
DeletePacks ==
    /\ repack = "written"
    /\ packs' = [n \in {n \in DOMAIN packs : packs[n].stamp = used.repacks} |-> packs[n]]
    /\ repack' = "deleted"
    /\ UNCHANGED loose
    /\ Touched
    /\ UNCHANGED <<ref, gone, permission, worker, used, named, lacked, closed, crashed>>
PruneLoose ==
    /\ repack = "deleted"
    /\ loose' = loose \ InPacks(packs)
    /\ repack' = "idle"
    /\ UNCHANGED packs
    /\ Touched
    /\ UNCHANGED <<ref, gone, permission, worker, used, named, lacked, closed, crashed>>

Fault == used.faults < MaxFaults /\ used' = [used EXCEPT !.faults = @ + 1]
\* An object is damaged or deleted.
Lose(revision) ==
    /\ Fault
    /\ revision <= used.commits /\ revision \notin gone
    /\ gone' = gone \cup {revision}
    /\ loose' = loose \ {revision}
    /\ packs' = [n \in DOMAIN packs |-> [packs[n] EXCEPT !.holds = @ \ {revision}]]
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
\* connection.ts: close ends the Worker and answers each waiting question.
Close(answered) ==
    /\ alive
    /\ alive' = FALSE
    /\ crashed' = Noted(crashed, [r \in Requests |-> TRUE])
    /\ asked' = [r \in Requests |->
        IF Working(r) /\ answered THEN Ended(r, "done", "failed")
        ELSE asked[r]]
    /\ UNCHANGED <<disk, permission, memory, named, lacked, moved, closed>>
Crash == Fault /\ Close(Mutant # "EachEnds")
\* A question or an answer does not arrive, so the Worker does no more for the request.
LoseMessage(r) ==
    /\ Fault
    /\ alive /\ Working(r) /\ asked[r].at # "lost"
    /\ asked' = [asked EXCEPT ![r].at = "lost"]
    /\ UNCHANGED <<disk, permission, worker, truth>>
\* The browser gives a messageerror event instead of the message.
NoticeLoss(r) ==
    /\ asked[r].at = "lost" /\ Mutant # "LostEnds"
    /\ Close(TRUE)
    /\ UNCHANGED used
\* The caller interrupts its request. The Worker gets a message about that.
Interrupt(r) ==
    /\ alive /\ Working(r) /\ asked[r].stop = "none"
    /\ Cardinality({other \in Requests : asked[other].stop # "none"}) < MaxStops
    /\ asked' = [asked EXCEPT ![r].stop = "sent"]
    /\ UNCHANGED <<disk, permission, worker, used, truth>>
Stop(r) ==
    /\ alive /\ asked[r].stop = "sent"
    /\ asked' = [asked EXCEPT ![r] =
        [IF Working(r) /\ Mutant # "StopsWork" THEN Ended(r, "stopped", "none") ELSE @
            EXCEPT !.stop = "arrived"]]
    /\ UNCHANGED <<disk, permission, worker, used, truth>>

----
\* The app. A question starts the Worker if there is none.
Ask(r, check, base) ==
    /\ asked[r].at = "idle"
    /\ asked' = [asked EXCEPT ![r] = [Idle EXCEPT !.at = "ref", !.check = check, !.base = base]]
    /\ alive' = TRUE
    /\ memory' = IF alive THEN memory ELSE {}
    /\ named' = [named EXCEPT ![r] = {Head}]
    /\ lacked' = [lacked EXCEPT ![r] = gone]
    /\ moved' = [moved EXCEPT ![r] = FALSE]
    /\ closed' = [closed EXCEPT ![r] = IF permission = "granted" THEN {} ELSE {permission}]
    /\ crashed' = [crashed EXCEPT ![r] = FALSE]
    /\ UNCHANGED <<disk, permission, used>>

Runs(r, at) == alive /\ asked[r].at = at
\* Each file access fails when the folder is closed. The page then asks for the exact state.
Refused(r) ==
    /\ alive /\ asked[r].at \in {"ref", "packed", "loose", "list", "pack", "look", "compare"}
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
    /\ asked' = IF asked[r].revision \in memory THEN Answer(r, "text")
                ELSE [asked EXCEPT ![r] = [@ EXCEPT !.at = "loose", !.mine = TRUE]]
    /\ UNCHANGED <<disk, permission, worker, used, truth>>
\* Git took away the file that the request reads, so this try ends at once.
Breaks(r) ==
    /\ \E at \in {"loose", "pack"} : Reads(r, at)
    /\ asked[r].touched
    /\ asked' = [asked EXCEPT ![r].at = "look"]
    /\ UNCHANGED <<disk, permission, worker, used, truth>>
ReadLoose(r) ==
    /\ Reads(r, "loose")
    /\ asked' = IF asked[r].revision \in loose THEN Answer(r, "text")
                ELSE [asked EXCEPT ![r].at = "list"]
    /\ UNCHANGED <<disk, permission, worker, used, truth>>
ListPacks(r) ==
    /\ Reads(r, "list")
    /\ asked' = [asked EXCEPT ![r] = [@ EXCEPT !.at = "pack", !.listed = DOMAIN packs]]
    /\ UNCHANGED <<disk, permission, worker, used, truth>>
ReadPack(r) ==
    /\ Reads(r, "pack")
    /\ LET held == UNION {packs[n].holds : n \in asked[r].listed \cap DOMAIN packs}
       IN /\ memory' = IF asked[r].mine THEN memory \cup held ELSE memory
          /\ asked' = IF asked[r].revision \in held THEN Answer(r, "text")
                      ELSE [asked EXCEPT ![r].at = "look"]
    /\ UNCHANGED <<disk, permission, alive, used, truth>>
\* files.ts: placesOf looks at the loose objects, and then at the packs.
Look(r) ==
    /\ Reads(r, "look")
    /\ asked' = [asked EXCEPT ![r] = [@ EXCEPT !.at = "compare", !.seen = asked[r].revision \in loose]]
    /\ UNCHANGED <<disk, permission, worker, used, truth>>
Fails(r, look) ==
    LET q == asked[r] IN
    \/ q.before = look
    \* The design before compared the names that two views knew, and took a view without a list
    \* for one with the same names.
    \/ Mutant = "MissingIsTrue" /\ q.attempt > 0 /\ q.listed \in {Unlisted, DOMAIN packs}
\* A failure is real if the look before the try and the look after it are the same.
Compare(r) ==
    /\ Reads(r, "compare")
    /\ LET q == asked[r]
           look == <<q.seen, {<<n, packs[n].stamp>> : n \in DOMAIN packs}>>
           last == q.attempt + 1 = MaxAttempts \/ Mutant = "ChangedIsTrue"
       IN IF Fails(r, look) \/ last
          THEN /\ asked' = Answer(r, IF Fails(r, look) THEN "missing" ELSE "changed")
               /\ UNCHANGED memory
          ELSE \* The next try takes a new view, which later requests share.
               /\ memory' = {}
               /\ asked' = [other \in Requests |->
                    IF other # r THEN [asked[other] EXCEPT !.mine = FALSE]
                    ELSE [q EXCEPT !.at = "loose", !.mine = TRUE, !.listed = Unlisted, !.before = look,
                                   !.touched = FALSE, !.attempt = @ + 1]]
    /\ UNCHANGED <<disk, permission, alive, used, truth>>

\* After the last answer nothing can break a rule any more.
Outside == (\E r \in Requests : asked[r].at \notin {"done", "stopped"}) /\
    \/ Commit \/ PackRef \/ PruneRef \/ WritePack \/ DeletePacks \/ PruneLoose
    \/ \E revision \in Revisions : Lose(revision)
    \/ \E state \in {"prompt", "denied"} : Withdraw(state)
    \/ Allow \/ Crash
Caller(r) ==
    \/ Ask(r, FALSE, None)
    \/ \E base \in 0..used.commits : Ask(r, TRUE, base)
    \/ Interrupt(r) \/ LoseMessage(r)
Work(r) ==
    \/ Refused(r) \/ ReadRef(r) \/ ReadPackedRef(r) \/ TakeView(r) \/ ReadLoose(r)
    \/ Breaks(r) \/ ListPacks(r) \/ ReadPack(r) \/ Look(r) \/ Compare(r)
    \/ Stop(r) \/ NoticeLoss(r)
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
MissingIsTrue == \A r \in Requests : Got(r, {"missing"}) => asked[r].revision \in lacked[r]
ChangedIsTrue == \A r \in Requests : Got(r, {"changed"}) => moved[r]
ReasonIsTrue == MissingIsTrue /\ \A r \in Requests :
    /\ Got(r, {"prompt", "denied"}) => asked[r].outcome \in closed[r]
    /\ Got(r, {"failed"}) => crashed[r]
\* The Worker does nothing for a caller that went away.
StopsWork == \A r \in Requests : asked[r].stop = "arrived" => ~Working(r)
EachEnds == \A r \in Requests : asked[r].at = "ref" ~> ~Working(r)
LostEnds == \A r \in Requests : asked[r].at = "lost" ~> ~Working(r)
====
