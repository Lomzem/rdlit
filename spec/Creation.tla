----------------------------- MODULE Creation -----------------------------
EXTENDS Integers, Sequences

\* One register creation and undo, or one Add field command on register A.
\* The map is empty or has two registers with a gap.
\* On a narrow screen Source closes before Add. Page tests cover opening and
\* toggling Source. Bun replays the map commands with a fixed form height.
CONSTANT Mutant
VARIABLES step, source, original, rows, after, draft, slots, pending, again, field
vars == <<step, source, original, rows, after, draft, slots, pending, again, field>>
Manual == {"Empty", "Denied"}
Invalid == {"name", "address"}
Places == IF original = <<>> THEN {0} ELSE DOMAIN original

\* Workbench.paste passes an empty string only when the user must paste by hand.
Start ==
    /\ original \in CASE step \in {"Open", "Reload"} -> {<<>>, <<"A", "B">>}
                        [] step \in {"Paste", "AddField"} -> {<<"A", "B">>}
                        [] OTHER -> {<<>>}
    /\ source = IF Mutant = "SourceChoice" THEN original = <<>> \/ step = "Paste"
                 ELSE step \in Manual
    /\ rows = original
    /\ after = 0
    /\ draft = "none"
    /\ slots = <<>>
    /\ pending = IF step = "AddField" THEN 1 ELSE 0
    /\ again = FALSE
    /\ field = "none"

RegisterInit == step \in {"New", "Open", "Reload", "Paste"} \cup Manual /\ Start
FieldInit == step = "AddField" /\ Start

Toggle ==
    /\ step' = IF source THEN "Hide" ELSE "Show"
    /\ source' = ~source
    /\ UNCHANGED <<rows, after, draft, slots, pending, again>>

\* Arranging.askRegister and answer. Zero denotes the first register on an empty map.
Add ==
    /\ ~source
    /\ step' = "Add"
    /\ after' \in Places
    /\ draft' = "default"
    /\ slots' = IF Mutant = "Inline" THEN <<>> ELSE <<after'>>
    /\ UNCHANGED <<source, rows, pending, again>>

Type ==
    /\ pending = 0
    /\ step' = "Type"
    /\ draft' \in (Invalid \cup {"fixed"}) \ {draft}
    /\ UNCHANGED <<source, rows, after, slots, pending, again>>

\* Arranging.addRegister validates before sending. A second Enter can beat the Worker.
Enter(shift) ==
    /\ IF draft \in Invalid
       THEN /\ step' = IF shift THEN "RejectRepeat" ELSE "Reject"
            /\ draft' = IF Mutant = "KeepsDraft" THEN "none" ELSE draft
            /\ UNCHANGED <<pending, again>>
       ELSE /\ step' = IF shift THEN "Repeat" ELSE "Enter"
            /\ again' = IF pending = 0 THEN shift ELSE again
            /\ pending' = IF Mutant = "OnlyOnce" THEN pending + 1 ELSE 1
            /\ UNCHANGED draft
    /\ UNCHANGED <<source, rows, after, slots>>

\* A read-only document refuses the Worker's edit. The same prompt stays open.
Refuse ==
    /\ pending = 1
    /\ step' = "Refuse"
    /\ pending' = 0
    /\ UNCHANGED <<source, rows, after, slots, draft, again>>

Escape ==
    /\ step' = IF draft = "next" THEN "Dismiss" ELSE "Escape"
    /\ draft' = "none"
    /\ slots' = <<>>
    /\ pending' = IF Mutant = "Cancels" THEN pending ELSE 0
    /\ UNCHANGED <<source, rows, after, again>>

\* compile/edits.ts inserts the declaration after the chosen one.
Commit ==
    /\ pending = 1
    /\ step' \in IF again THEN {"Commit", "Away"} ELSE {"Commit"}
    /\ LET name == IF draft = "fixed" THEN "DATA" ELSE IF original = <<>> THEN "REG_0" ELSE "REG_2"
           at == IF Mutant = "AtAnchor" THEN Len(rows) ELSE after
       IN rows' = SubSeq(rows, 1, at) \o <<name>> \o SubSeq(rows, at + 1, Len(rows))
    /\ LET reopen == again /\ (step' = "Commit" \/ Mutant = "RepeatOwned")
       IN /\ draft' = IF reopen THEN "next" ELSE "none"
          /\ slots' = IF reopen THEN <<after + 1>> ELSE <<>>
    /\ pending' = 0
    /\ UNCHANGED <<source, after, again>>

Undo ==
    /\ step' = "Undo"
    /\ rows' = IF Mutant = "Restored" THEN rows ELSE original
    /\ UNCHANGED <<source, after, draft, slots, pending, again>>

RegisterNext ==
    /\ step # "Undo"
    /\ UNCHANGED <<original, field>>
    /\ CASE draft = "next" -> Escape
         [] rows # original -> Undo
         [] draft = "none" -> Toggle \/ Add
         [] OTHER -> Type \/ (\E shift \in BOOLEAN : Enter(shift)) \/ Escape \/ Commit \/ Refuse

\* Arranging.addField(true) holds the name until the Worker accepts the field.
\* Leaving the heading drops the name. Escape drops the entire edit.
\* The page tests cover focus changes during open and Enter before the reply.
FieldEnds == {"TakeField", "CancelField", "RefuseField", "LateField"}
FieldSteps == {"AddField", "TypeField", "LeaveField"} \cup FieldEnds
FieldNext ==
    /\ UNCHANGED <<source, original, rows, after, draft, slots, again>>
    /\ \/ /\ step = "CancelField"
          /\ step' = "LateField"
          /\ field' = IF Mutant = "FieldOwned" THEN "default" ELSE field
          /\ UNCHANGED pending
       \/ /\ step \in {"AddField", "TypeField"}
          /\ step' = IF step = "AddField" THEN "TypeField" ELSE "LeaveField"
          /\ UNCHANGED <<pending, field>>
       \/ /\ pending = 1
          /\ step' \in FieldEnds \ {"LateField"}
          /\ pending' = 0
          /\ field' = CASE step' # "TakeField" -> "none"
                        [] step = "TypeField" -> "draft"
                        [] OTHER -> "default"

Next == IF step \in FieldSteps THEN FieldNext ELSE RegisterNext
Spec == (RegisterInit \/ FieldInit) /\ [][Next]_vars
SourceChoice == source = (step \in Manual \cup {"Show"})
Inline == slots = CASE draft = "none" -> <<>>
                    [] draft = "next" -> <<after + 1>>
                    [] OTHER -> <<after>>
KeepsDraft == step \in {"Reject", "RejectRepeat", "Refuse"} =>
    /\ draft \in (IF step = "Refuse" THEN {"default", "fixed"} ELSE Invalid)
    /\ pending = 0 /\ rows = original
Cancels == step = "Escape" => draft = "none" /\ pending = 0 /\ rows = original
OnlyOnce == pending <= 1
RepeatOwned == (draft = "next") = (step = "Commit" /\ again)
AtAnchor == step \in {"Commit", "Away"} =>
    /\ after \in Places /\ pending = 0
    /\ Len(rows) = Len(original) + 1
    /\ SubSeq(rows, 1, after) \o SubSeq(rows, after + 2, Len(rows)) = original
Restored == step = "Undo" => rows = original
FieldOwned == [][step' \in FieldEnds =>
    /\ pending' = 0
    /\ (field' # "none") = (step' = "TakeField")
    /\ (field' = "draft") = (step' = "TakeField" /\ step = "TypeField")]_vars
=============================================================================
