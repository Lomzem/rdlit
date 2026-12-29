----------------------------- MODULE Creation -----------------------------
EXTENDS Integers, Sequences

\* One creation and one undo. The map is empty or has two registers with a gap.
\* On a narrow screen Source closes before Add. Page tests cover opening and
\* toggling Source. Bun replays the map commands with a fixed form height.
CONSTANT Mutant
VARIABLES step, source, original, rows, after, draft, slots, pending
vars == <<step, source, original, rows, after, draft, slots, pending>>
Manual == {"Empty", "Denied"}
Invalid == {"name", "address"}
Places == IF original = <<>> THEN {0} ELSE DOMAIN original

\* Workbench.paste passes an empty string only when the user must paste by hand.
Init ==
    /\ step \in {"New", "Open", "Reload", "Paste"} \cup Manual
    /\ original \in CASE step \in {"Open", "Reload"} -> {<<>>, <<"A", "B">>}
                        [] step = "Paste" -> {<<"A", "B">>}
                        [] OTHER -> {<<>>}
    /\ source = IF Mutant = "SourceChoice" THEN original = <<>> \/ step = "Paste"
                 ELSE step \in Manual
    /\ rows = original
    /\ after = 0
    /\ draft = "none"
    /\ slots = <<>>
    /\ pending = 0

Toggle ==
    /\ step' = IF source THEN "Hide" ELSE "Show"
    /\ source' = ~source
    /\ UNCHANGED <<rows, after, draft, slots, pending>>

\* Arranging.askRegister and answer. Zero denotes the first register on an empty map.
Add ==
    /\ ~source
    /\ step' = "Add"
    /\ after' \in Places
    /\ draft' = "default"
    /\ slots' = IF Mutant = "Inline" THEN <<>> ELSE <<after'>>
    /\ UNCHANGED <<source, rows, pending>>

Type ==
    /\ pending = 0
    /\ step' = "Type"
    /\ draft' \in (Invalid \cup {"fixed"}) \ {draft}
    /\ UNCHANGED <<source, rows, after, slots, pending>>

\* Arranging.addRegister validates before sending. A second Enter can beat the Worker.
Enter ==
    /\ IF draft \in Invalid
       THEN /\ step' = "Reject"
            /\ draft' = IF Mutant = "KeepsDraft" THEN "none" ELSE draft
            /\ UNCHANGED pending
       ELSE /\ step' = "Enter"
            /\ pending' = IF Mutant = "OnlyOnce" THEN pending + 1 ELSE 1
            /\ UNCHANGED draft
    /\ UNCHANGED <<source, rows, after, slots>>

Escape ==
    /\ step' = "Escape"
    /\ draft' = "none"
    /\ slots' = <<>>
    /\ pending' = IF Mutant = "Cancels" THEN pending ELSE 0
    /\ UNCHANGED <<source, rows, after>>

\* compile/edits.ts inserts the declaration after the chosen one.
Commit ==
    /\ pending = 1
    /\ step' = "Commit"
    /\ LET name == IF draft = "fixed" THEN "DATA" ELSE IF original = <<>> THEN "REG_0" ELSE "REG_2"
           at == IF Mutant = "AtAnchor" THEN Len(rows) ELSE after
       IN rows' = SubSeq(rows, 1, at) \o <<name>> \o SubSeq(rows, at + 1, Len(rows))
    /\ draft' = "none"
    /\ slots' = <<>>
    /\ pending' = 0
    /\ UNCHANGED <<source, after>>

Undo ==
    /\ step' = "Undo"
    /\ rows' = IF Mutant = "Restored" THEN rows ELSE original
    /\ UNCHANGED <<source, after, draft, slots, pending>>

Next ==
    /\ step # "Undo"
    /\ UNCHANGED original
    /\ CASE step = "Commit" -> Undo
         [] draft = "none" -> Toggle \/ Add
         [] OTHER -> Type \/ Enter \/ Escape \/ Commit

Spec == Init /\ [][Next]_vars
SourceChoice == source = (step \in Manual \cup {"Show"})
Inline == slots = (IF draft = "none" THEN <<>> ELSE <<after>>)
KeepsDraft == step = "Reject" => draft \in Invalid /\ pending = 0 /\ rows = original
Cancels == step = "Escape" => draft = "none" /\ pending = 0 /\ rows = original
OnlyOnce == pending <= 1
AtAnchor == step = "Commit" =>
    /\ after \in Places /\ draft = "none" /\ pending = 0
    /\ Len(rows) = Len(original) + 1
    /\ SubSeq(rows, 1, after) \o SubSeq(rows, after + 2, Len(rows)) = original
Restored == step = "Undo" => rows = original
=============================================================================
