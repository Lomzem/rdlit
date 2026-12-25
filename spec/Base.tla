---- MODULE Base ----
\* How src/features/base reads a version while git changes the repository.
\* Each request asks once. The second one can meet the packs that the first one left in memory.
\* A revision is a commit with its text. HEAD names one branch, and a commit makes the next one.
\* It assumes that git replaces a ref file in one step, and that a hash finds each damage.
\* A new pack can have the name of an old one. Only its stamp (size and time) is always new.
\* The browser refuses to read a file that git replaced or deleted after the file was opened.
\*
\* replay.test.ts takes the steps of random behaviours in the code and compares the answers.
\* The model does not cover these. Other tests in src/features/base/git do:
\* - One object stands for the commit, the trees and the text of a revision. A read of several
\*   objects, and a history, meet more steps of git than a request here. (moments, oracle)
\* - A pack and its index are one file, so the new pack never meets the old index. (moments)
\* - Git also deletes directories, sometimes during a look. (moments)
\* - Settings, replacements, shallow and grafts are read once and do not change here. (moments)
EXTENDS Integers, FiniteSets, TLC
CONSTANTS Requests, Names, MaxCommits, MaxRepacks, MaxFaults, MaxStops, MaxAttempts, Mutant
VARIABLES
    ref,        \* the branch on disk: its loose file, and its line in packed-refs
    kept,       \* the revisions that the branch reaches
    loose,      \* the revisions in loose object files
    packs,      \* name -> the stamp and the revisions of a pack on disk
    repack,     \* the step of git gc: "idle", "written" or "deleted"
    permission, \* of the folder
    alive,      \* the Worker runs
    known,      \* the packs that the last look of any request found, as <<name, stamp>>
    loaded,     \* a pack in memory -> its revisions, and whether more than the index is there
    asked,      \* request -> its state, see Idle
    used,       \* counts commits, repacks and faults to bound the model
    \* What was true at any time since a request started, to judge its answer:
    named, lacked, moved, closed, crashed
disk == <<ref, kept, loose, packs, repack>>
worker == <<alive, known, loaded>>
truth == <<named, lacked, moved, closed, crashed>>
vars == <<disk, permission, worker, asked, used, truth>>

None == -1
Same == Permutations(Requests)
Revisions == 0..MaxCommits
Nothing == [p \in {} |-> [holds |-> {}, whole |-> FALSE]]

NoLook == <<FALSE, {<<0, None>>}>>
\* `at` is the step of the Worker. `again`: it resolves the ref again after a failure.
\* `attempt` counts the looks, and `before` is the last one. `seen`: it found a loose object.
\* `listed`: the packs that the request still has to read.
\* `stop`: the way of the message that the caller waits no more.
Idle == [at |-> "idle", check |-> FALSE, base |-> None, packed |-> None, revision |-> None,
         again |-> FALSE, seen |-> FALSE, listed |-> {}, before |-> NoLook,
         attempt |-> 0, stop |-> "none", outcome |-> "none"]
Head == IF ref.loose # None THEN ref.loose ELSE ref.packed
InPacks(ps) == UNION {ps[n].holds : n \in DOMAIN ps}
OnDisk == {<<n, packs[n].stamp>> : n \in DOMAIN packs}
Lost == (0..used.commits) \ (loose \cup InPacks(packs))
Working(r) == asked[r].at \notin {"idle", "done", "stopped"}
\* Truth is only noted for the requests that run.
Noted(old, new) == [r \in Requests |-> IF Working(r) THEN new[r] ELSE old[r]]
\* An ended request keeps only what the rules ask about.
Ended(r, at, outcome) ==
    LET q == asked[r] IN
    [Idle EXCEPT !.at = at, !.outcome = outcome, !.check = q.check, !.base = q.base,
                 !.revision = q.revision, !.stop = q.stop]
Answer(r, outcome) == [asked EXCEPT ![r] = Ended(r, "done", outcome)]
\* Git changed the places of the objects.
Touched ==
    /\ moved' = Noted(moved, [r \in Requests |-> TRUE])
    /\ lacked' = Noted(lacked, [r \in Requests |-> lacked[r] \cup Lost'])

Init ==
    /\ ref = [loose |-> 0, packed |-> None]
    /\ kept = {0}
    /\ loose = {0}
    /\ packs = [n \in {} |-> [stamp |-> 0, holds |-> {}]]
    /\ repack = "idle"
    /\ permission = "granted"
    /\ alive = TRUE
    /\ known = {}
    /\ loaded = Nothing
    /\ asked = [r \in Requests |-> Idle]
    /\ used = [commits |-> 0, repacks |-> 0, faults |-> 0]
    /\ named = [r \in Requests |-> {}]
    /\ lacked = [r \in Requests |-> {}]
    /\ moved = [r \in Requests |-> FALSE]
    /\ closed = [r \in Requests |-> {}]
    /\ crashed = [r \in Requests |-> FALSE]

----
\* Git and the user, outside the app
\* git commit --amend takes the last commit away from the branch.
Commit ==
    /\ used.commits < MaxCommits
    /\ LET next == used.commits + 1 IN
       /\ loose' = loose \cup {next}
       /\ ref' = [ref EXCEPT !.loose = next]
       /\ \E amends \in BOOLEAN : kept' = {next} \cup IF amends THEN kept \ {Head} ELSE kept
       /\ used' = [used EXCEPT !.commits = next]
       /\ named' = Noted(named, [r \in Requests |-> named[r] \cup {next}])
    /\ UNCHANGED <<packs, repack, permission, worker, asked, lacked, moved, closed, crashed>>

\* git pack-refs writes the packed value first and then deletes the loose file.
PackRef ==
    /\ ref.loose # None /\ ref.packed # ref.loose
    /\ ref' = [ref EXCEPT !.packed = ref.loose]
    /\ UNCHANGED <<kept, loose, packs, repack, permission, worker, asked, used, truth>>
PruneRef ==
    /\ ref.loose # None /\ ref.packed = ref.loose
    /\ ref' = [ref EXCEPT !.loose = None]
    /\ UNCHANGED <<kept, loose, packs, repack, permission, worker, asked, used, truth>>

\* git gc --prune=now writes the new pack, then deletes the old packs, then the loose objects.
\* A revision that the branch does not reach is not in the new pack, and its loose object goes.
WritePack ==
    /\ repack = "idle" /\ used.repacks < MaxRepacks
    /\ \E name \in Names :
        packs' = [n \in DOMAIN packs \cup {name} |->
            IF n # name THEN packs[n]
            ELSE [stamp |-> used.repacks + 1, holds |-> kept \ Lost]]
    /\ repack' = "written"
    /\ used' = [used EXCEPT !.repacks = @ + 1]
    /\ UNCHANGED loose
    /\ Touched
    /\ UNCHANGED <<ref, kept, permission, worker, asked, named, closed, crashed>>
DeletePacks ==
    /\ repack = "written"
    /\ packs' = [n \in {n \in DOMAIN packs : packs[n].stamp % 100 = used.repacks} |-> packs[n]]
    /\ repack' = "deleted"
    /\ UNCHANGED <<loose, used>>
    /\ Touched
    /\ UNCHANGED <<ref, kept, permission, worker, asked, named, closed, crashed>>
PruneLoose ==
    /\ repack = "deleted"
    /\ loose' = (loose \cap kept) \ InPacks(packs)
    /\ repack' = "idle"
    /\ UNCHANGED <<packs, used>>
    /\ Touched
    /\ UNCHANGED <<ref, kept, permission, worker, asked, named, closed, crashed>>

Fault == used.faults < MaxFaults /\ used' = [used EXCEPT !.faults = @ + 1]
\* An object is damaged or deleted. A pack without it is another file.
Lose(revision) ==
    /\ Fault
    /\ revision \in (0..used.commits) \ Lost
    /\ loose' = loose \ {revision}
    /\ packs' = [n \in DOMAIN packs |->
        IF revision \notin packs[n].holds THEN packs[n]
        ELSE [stamp |-> packs[n].stamp + 100, holds |-> packs[n].holds \ {revision}]]
    /\ lacked' = Noted(lacked, [r \in Requests |-> lacked[r] \cup {revision}])
    /\ UNCHANGED <<ref, kept, repack, permission, worker, asked, named, moved, closed, crashed>>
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
    /\ UNCHANGED <<disk, permission, known, loaded, named, lacked, moved, closed>>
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
    /\ known' = IF alive THEN known ELSE {}
    /\ loaded' = IF alive THEN loaded ELSE Nothing
    /\ named' = [named EXCEPT ![r] = {Head}]
    /\ lacked' = [lacked EXCEPT ![r] = Lost]
    /\ moved' = [moved EXCEPT ![r] = FALSE]
    /\ closed' = [closed EXCEPT ![r] = IF permission = "granted" THEN {} ELSE {permission}]
    /\ crashed' = [crashed EXCEPT ![r] = FALSE]
    /\ UNCHANGED <<disk, permission, used>>

Runs(r, at) == alive /\ asked[r].at = at
\* Each file access fails when the folder is closed. The page then asks for the exact state.
Refused(r) ==
    /\ alive /\ asked[r].at \in {"ref", "packed", "loose", "look", "list", "stat"}
    /\ permission # "granted"
    /\ asked' = Answer(r, IF Mutant = "ReasonIsTrue" THEN "missing" ELSE permission)
    /\ UNCHANGED <<disk, permission, worker, used, truth>>
Reads(r, at) == Runs(r, at) /\ permission = "granted"

\* objects.ts: read first tries the packs that are in memory.
\* repository.ts: whileNamed. Git deletes a commit only after its branch went on.
Resolved(r, revision) ==
    LET q == asked[r] IN
    IF q.check
    THEN Answer(r, IF revision = q.base \/ Mutant = "NoticesChange" THEN "same" ELSE "other")
    ELSE IF q.again
    THEN Answer(r, IF revision = q.revision \/ Mutant = "MissingIsTrue" THEN "missing" ELSE "changed")
    ELSE [asked EXCEPT ![r] = [@ EXCEPT !.at = "pack", !.revision = revision, !.listed = known]]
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

\* objects.ts: #settled. A try failed, or there was no whole look.
Retried(r) ==
    LET q == asked[r] IN
    IF q.attempt = MaxAttempts \/ (q.attempt > 0 /\ Mutant = "ChangedIsTrue")
    THEN Answer(r, "changed")
    ELSE [asked EXCEPT ![r] = [@ EXCEPT !.at = "look", !.listed = {}]]
First(ps) == CHOOSE p \in ps : \A other \in ps : p[1] <= other[1]
\* pack.ts: read needs only the index to know that a pack does not hold an object.
ReadPack(r) ==
    /\ Runs(r, "pack") /\ asked[r].listed # {}
    /\ LET q == asked[r]
           p == First(q.listed)
           inMemory == p \in DOMAIN loaded
           holds == IF inMemory THEN loaded[p].holds ELSE packs[p[1]].holds
           needsDisk == ~inMemory \/ (q.revision \in holds /\ ~loaded[p].whole)
       IN IF needsDisk /\ permission # "granted"
          THEN asked' = Answer(r, permission) /\ UNCHANGED loaded
          ELSE IF needsDisk /\ p \notin OnDisk
          THEN asked' = [asked EXCEPT ![r].listed = @ \ {p}] /\ UNCHANGED loaded
          ELSE /\ loaded' = (p :> [holds |-> holds, whole |-> q.revision \in holds
                                    \/ (inMemory /\ loaded[p].whole)]) @@ loaded
               /\ asked' = IF q.revision \in holds THEN Answer(r, "text")
                           ELSE [asked EXCEPT ![r].listed = @ \ {p}]
    /\ UNCHANGED <<disk, permission, alive, known, used, truth>>
EndPacks(r) ==
    /\ Runs(r, "pack") /\ asked[r].listed = {}
    /\ asked' = IF asked[r].attempt = 0 \/ asked[r].seen
                THEN [asked EXCEPT ![r].at = "loose"] ELSE Retried(r)
    /\ UNCHANGED <<disk, permission, worker, used, truth>>
ReadLoose(r) ==
    /\ Reads(r, "loose")
    /\ asked' = IF asked[r].revision \in loose THEN Answer(r, "text") ELSE Retried(r)
    /\ UNCHANGED <<disk, permission, worker, used, truth>>
\* objects.ts: lookFor looks at the loose objects, and then at the packs.
Look(r) ==
    /\ Reads(r, "look")
    /\ asked' = [asked EXCEPT ![r] = [@ EXCEPT !.at = "list", !.seen = asked[r].revision \in loose]]
    /\ UNCHANGED <<disk, permission, worker, used, truth>>
ListPacks(r) ==
    /\ Reads(r, "list")
    /\ asked' = [asked EXCEPT ![r] = [@ EXCEPT !.at = "stat", !.listed = DOMAIN packs]]
    /\ UNCHANGED <<disk, permission, worker, used, truth>>
SameLook(before, look) ==
    IF Mutant = "MissingIsTrue"
    THEN before[1] = look[1] /\ {p[1] : p \in before[2]} = {p[1] : p \in look[2]}
    ELSE before = look
\* A failure is real if the look before the try and the look after it are the same.
\* pack.ts: update keeps what is in memory only for the packs that did not change. The model leaves
\* out the limit of that memory: a pack that has to go is read again from the same file.
StatPacks(r) ==
    /\ Reads(r, "stat")
    /\ LET q == [asked[r] EXCEPT !.attempt = @ + 1]
           found == {p \in OnDisk : p[1] \in q.listed}
           look == <<q.seen, found>>
           readsNow == UNION {asked[other].listed :
                                other \in {other \in Requests \ {r} : asked[other].at = "pack"}}
       IN IF ~(q.listed \subseteq DOMAIN packs)
          THEN /\ asked' = IF q.attempt = MaxAttempts THEN Answer(r, "changed")
                           ELSE [asked EXCEPT ![r] =
                               [q EXCEPT !.at = "look", !.before = NoLook, !.listed = {}]]
               /\ UNCHANGED <<known, loaded>>
          ELSE IF SameLook(q.before, look)
          THEN /\ asked' = [asked EXCEPT ![r] =
                    [Idle EXCEPT !.at = "ref", !.again = TRUE, !.revision = q.revision, !.stop = q.stop]]
               /\ UNCHANGED <<known, loaded>>
          ELSE /\ asked' = [asked EXCEPT ![r] =
                    [q EXCEPT !.at = "pack", !.before = look, !.listed = found]]
               /\ known' = found
               /\ loaded' = [p \in {p \in DOMAIN loaded :
                                    p \in readsNow \/ (p \in known /\ p \in found)} |-> loaded[p]]
    /\ UNCHANGED <<disk, permission, alive, used, truth>>

\* After the last answer nothing can break a rule any more.
Waits == \E r \in Requests : asked[r].at \notin {"done", "stopped"}
Git == Waits /\
    \/ Commit \/ PackRef \/ PruneRef \/ WritePack \/ DeletePacks \/ PruneLoose
    \/ \E revision \in Revisions : Lose(revision)
Outside == Waits /\
    \/ \E state \in {"prompt", "denied"} : Withdraw(state)
    \/ Allow \/ Crash
Asks(r) == Ask(r, FALSE, None) \/ \E base \in 0..used.commits : Ask(r, TRUE, base)
Work(r) ==
    \/ Refused(r) \/ ReadRef(r) \/ ReadPackedRef(r) \/ ReadPack(r) \/ EndPacks(r)
    \/ ReadLoose(r) \/ Look(r) \/ ListPacks(r) \/ StatPacks(r)
    \/ Stop(r) \/ NoticeLoss(r)
Next == Git \/ Outside \/ \E r \in Requests : Asks(r) \/ Interrupt(r) \/ LoseMessage(r) \/ Work(r)
Spec == Init /\ [][Next]_vars /\ \A r \in Requests : WF_vars(Work(r))
\* For BaseReplay.cfg: the code below the Worker, with a folder that stays open.
Replay == Init /\ [][Git \/ \E r \in Requests : Asks(r) \/ Work(r)]_vars

----
Got(r, outcomes) == asked[r].at = "done" /\ asked[r].outcome \in outcomes
\* A text belongs to a commit that HEAD named during the request.
NeverWrong == \A r \in Requests : Got(r, {"text"}) => asked[r].revision \in named[r]
\* The caller learns of each new commit, and only of a real one.
NoticesChange == \A r \in Requests :
    /\ Got(r, {"same"}) => asked[r].base \in named[r]
    /\ Got(r, {"other"}) => named[r] # {asked[r].base}
\* Git alone never makes an object look missing, also not when it deletes an old commit.
MissingIsTrue == \A r \in Requests :
    Got(r, {"missing"}) => used.faults > 0 /\ asked[r].revision \in lacked[r]
\* A commit that its branch left can also be damaged, and then the branch tells of the change.
ChangedIsTrue == \A r \in Requests : Got(r, {"changed"}) => moved[r] \/ named[r] # {asked[r].revision}
ReasonIsTrue == MissingIsTrue /\ \A r \in Requests :
    /\ Got(r, {"prompt", "denied"}) => asked[r].outcome \in closed[r]
    /\ Got(r, {"failed"}) => crashed[r]
\* The Worker does nothing for a caller that went away.
StopsWork == \A r \in Requests : asked[r].stop = "arrived" => ~Working(r)
EachEnds == \A r \in Requests : asked[r].at = "ref" ~> ~Working(r)
LostEnds == \A r \in Requests : asked[r].at = "lost" ~> ~Working(r)
====
