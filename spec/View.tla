------------------------------- MODULE View --------------------------------
EXTENDS Integers

\* Three registers in address order. Only the middle one has a folder.
\* Actions settle before the next input. Find accepts one exact hit. Source
\* is closed. In Properties, focus records the opener for hideProperties.
\* Only MIDDLE.low has valid edits, followed by Declaration or Escape.
CONSTANT Mutant
VARIABLES selected, open, folded, focus, draft, savedLow, panels, step, target
vars == <<selected, open, folded, focus, draft, savedLow, panels, step, target>>
Registers == 1..3
Visible == IF folded THEN {1, 3} ELSE Registers
At(node, field) == [node |-> node, field |-> field]
Heading(node) == At(node, -1)
None == Heading(0)
Control(place) == [node |-> place.node, field |-> place.field, button |-> ""]
Button(name) == [node |-> selected.node, field |-> -1, button |-> name]
OnHeading == focus = Control(Heading(selected.node))
Invalid == draft = "9bad"
Valid == draft # "" /\ ~Invalid

Init ==
    /\ selected = None /\ open = FALSE /\ folded = FALSE
    /\ focus = Control(None) /\ draft = "" /\ savedLow = "low" /\ panels = {}
    /\ step = "Init" /\ target = None

Did(action) == step' = action /\ target' = None

\* Session.select owns the view. MapState.open also reveals a hidden hit.
Enter(place) ==
    /\ selected' = place /\ open' = TRUE
    /\ focus' = Control(place)
    /\ folded' = (folded /\ place.node # 2)
    /\ draft' = "" /\ panels' = {}

Browse ==
    \/ /\ Did("Fold")
       /\ folded' = ~folded /\ focus' = Control(None)
       /\ UNCHANGED <<selected, open, draft, panels>>
    \/ /\ step' \in {"Open", "Find"}
       /\ target' \in [node : Registers, field : -1..1]
       /\ step' = "Find" \/ target'.node \in Visible
       /\ Enter(IF Mutant = "RequestedTarget" /\ step' = "Find"
                THEN Heading(target'.node) ELSE target')

\* MapState.close returns focus to the current register, even after stepping.
Back ==
    /\ open' = FALSE /\ draft' = "" /\ panels' = {}
    /\ focus' = Control(Heading(IF Mutant = "ReturnRow" THEN 1 ELSE selected.node))
    /\ UNCHANGED <<selected, folded>>

Move(delta) ==
    LET next == selected.node + delta
        skip == next \notin Visible /\ Mutant # "NearestVisible"
    IN IF next \in Registers THEN Enter(Heading(IF skip THEN next + delta ELSE next))
       ELSE UNCHANGED <<selected, open, folded, focus, draft, panels>>

Navigate ==
    /\ step' \in {"Map", "Previous", "Next"} /\ target' = None
    /\ IF Invalid /\ Mutant # "InvalidStays"
       THEN UNCHANGED <<selected, open, folded, focus, draft, panels>>
       ELSE CASE step' = "Map" -> Back
              [] step' = "Previous" -> Move(-1)
              [] OTHER -> Move(1)

Escape ==
    /\ Did("Escape")
    /\ IF draft # "" /\ Mutant # "EscapeOrder"
       THEN /\ draft' = "" /\ UNCHANGED <<selected, open, folded, focus, panels>>
       ELSE IF panels # {} \/ ~OnHeading
            THEN /\ panels' = {} /\ draft' = ""
                 /\ focus' = IF "Properties" \in panels /\ Mutant # "Opener"
                             THEN focus ELSE Control(Heading(selected.node))
                 /\ UNCHANGED <<selected, open, folded>>
            ELSE Back

\* A click focuses the button before showProperties saves the opener.
Properties ==
    /\ "Properties" \notin panels /\ draft = ""
    /\ (Did("Properties") \/ (OnHeading /\ Did("Shortcut")))
    /\ focus' = IF step' = "Shortcut" THEN focus ELSE Button("Properties")
    /\ panels' = IF Mutant = "Exclusive" THEN panels \cup {"Properties"} ELSE {"Properties"}
    /\ selected' = IF selected.field = -1 THEN At(selected.node, 0) ELSE selected
    /\ UNCHANGED <<open, folded, draft>>

\* Only refused clicks inside Field properties. The mutant lets blur
\* discard the identifier before the panel can check it.
LeaveProperties ==
    /\ Invalid /\ "Properties" \in panels
    /\ Did("CloseProperties") \/ Did("RegisterScope")
    /\ draft' = IF Mutant = "InvalidStays" THEN "" ELSE draft
    /\ UNCHANGED <<selected, open, folded, focus, panels>>

Declaration ==
    /\ Did("Declaration")
    /\ IF Invalid THEN UNCHANGED <<draft, panels, focus, savedLow>>
       ELSE /\ draft' = "" /\ focus' = Button("Declaration")
            /\ panels' = IF "Declaration" \in panels THEN {} ELSE {"Declaration"}
            /\ savedLow' = IF Valid /\ Mutant # "Committed" THEN draft ELSE savedLow
    /\ UNCHANGED <<selected, open, folded>>

Type ==
    /\ draft = "" /\ selected.field >= 0
    /\ \/ Did("Invalid") /\ draft' = "9bad"
       \/ /\ selected = At(2, 1) /\ "Properties" \notin panels
          /\ Did("Valid") /\ draft' = IF savedLow = "low" THEN "speed" ELSE "low"
    /\ focus' = IF "Properties" \in panels THEN focus ELSE Control(selected)
    /\ UNCHANGED <<selected, open, folded, panels>>

Next ==
    \/ open /\ Declaration
    \/ /\ UNCHANGED savedLow
       /\ IF open THEN Escape \/ (~Valid /\ (Navigate \/ Type \/ Properties \/ LeaveProperties))
          ELSE Browse

Spec == Init /\ [][Next]_vars

RequestedTarget == step \in {"Open", "Find"} =>
    open /\ selected = target /\ focus = Control(target) /\ selected.node \in Visible

NearestVisible == [][~Invalid /\ step' \in {"Next", "Previous"} =>
    LET dir == IF step' = "Next" THEN 1 ELSE -1
        distance(n) == dir * (n - selected.node)
        candidates == {n \in Visible : distance(n) > 0}
    IN IF candidates = {} THEN UNCHANGED <<selected, open, folded, focus, panels>>
       ELSE /\ open' /\ folded' = folded /\ selected'.node \in candidates
            /\ \A n \in candidates : distance(n) >= distance(selected'.node)
            /\ focus' = Control(Heading(selected'.node)) /\ panels' = {}]_vars

InvalidStays == [][Invalid /\ step' # "Escape" =>
    open' /\ UNCHANGED <<draft, selected, focus, panels>>]_vars

ReturnRow == [][open /\ ((step' = "Map" /\ draft = "") \/
    (step' = "Escape" /\ draft = "" /\ panels = {} /\ OnHeading)) =>
    /\ ~open' /\ selected'.node = selected.node /\ focus' = Control(Heading(selected.node))
    /\ selected.node \in Visible' /\ panels' = {}]_vars

EscapeOrder == [][step' = "Escape" /\ (draft # "" \/ panels # {} \/ ~OnHeading) =>
    /\ open' /\ selected' = selected /\ draft' = ""
    /\ IF draft # "" THEN UNCHANGED <<focus, panels>>
       ELSE panels' = {} /\ ("Properties" \notin panels => OnHeading')]_vars

Opener == [][
    /\ (step' = "Properties" => focus' = Button("Properties"))
    /\ (step' = "Shortcut" => OnHeading')
    /\ (step' = "Escape" /\ draft = "" /\ "Properties" \in panels => focus' = focus)]_vars

Exclusive == [][~Invalid =>
    /\ (step' \in {"Properties", "Shortcut"} => panels' = {"Properties"})
    /\ (step' = "Declaration" => panels' = (IF "Declaration" \in panels THEN {} ELSE {"Declaration"}))]_vars
Committed == [][IF Valid /\ step' = "Declaration" THEN draft' = "" /\ savedLow' = draft
                 ELSE UNCHANGED savedLow]_vars
=============================================================================
