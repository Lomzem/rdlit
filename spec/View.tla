------------------------------- MODULE View --------------------------------
EXTENDS Integers

\* Three registers in address order. Only the middle one has a folder.
\* Each action ends after focus settles. Find includes accepting one exact hit.
\* The source is closed. A draft is an invalid identifier. While a panel
\* is up, focus denotes the control underneath it, not the panel's input.
CONSTANT Mutant
VARIABLES selected, open, folded, focus, draft, panels, step, target
vars == <<selected, open, folded, focus, draft, panels, step, target>>
Registers == 1..3
Visible == IF folded THEN {1, 3} ELSE Registers
At(node, field) == [node |-> node, field |-> field]
Heading(node) == At(node, -1)
None == Heading(0)

Init ==
    /\ selected = None /\ open = FALSE /\ folded = FALSE
    /\ focus = None /\ draft = FALSE /\ panels = {}
    /\ step = "Init" /\ target = None

Did(action) == step' = action /\ target' = None

\* Session.select owns the view. MapState.open also reveals a hidden hit.
Enter(place) ==
    /\ selected' = place /\ open' = TRUE
    /\ focus' = place
    /\ folded' = (folded /\ place.node # 2)
    /\ draft' = FALSE /\ panels' = {}

Browse ==
    \/ /\ Did("Fold")
       /\ folded' = ~folded /\ focus' = None
       /\ UNCHANGED <<selected, open, draft, panels>>
    \/ /\ step' \in {"Open", "Find"}
       /\ target' \in [node : Registers, field : -1..1]
       /\ step' = "Find" \/ target'.node \in Visible
       /\ Enter(IF Mutant = "RequestedTarget" /\ step' = "Find"
                THEN Heading(target'.node) ELSE target')

\* MapState.close returns focus to the current register, even after stepping.
Back ==
    /\ open' = FALSE /\ draft' = FALSE /\ panels' = {}
    /\ focus' = Heading(IF Mutant = "ReturnRow" THEN 1 ELSE selected.node)
    /\ UNCHANGED <<selected, folded>>

Move(delta) ==
    LET next == selected.node + delta
        skip == next \notin Visible /\ Mutant # "NearestVisible"
    IN IF next \in Registers THEN Enter(Heading(IF skip THEN next + delta ELSE next))
       ELSE UNCHANGED <<selected, open, folded, focus, draft, panels>>

Navigate ==
    /\ step' \in {"Map", "Previous", "Next"} /\ target' = None
    /\ IF draft /\ Mutant # "InvalidStays"
       THEN UNCHANGED <<selected, open, folded, focus, draft, panels>>
       ELSE CASE step' = "Map" -> Back
              [] step' = "Previous" -> Move(-1)
              [] OTHER -> Move(1)

\* Escape cancels the box before leaving it. Panels open from the heading here.
Escape ==
    /\ Did("Escape")
    /\ IF draft /\ Mutant # "EscapeOrder"
       THEN /\ draft' = FALSE /\ UNCHANGED <<selected, open, folded, focus, panels>>
       ELSE IF panels # {} \/ focus.field >= 0
            THEN /\ panels' = {} /\ focus' = Heading(selected.node) /\ draft' = FALSE
                 /\ UNCHANGED <<selected, open, folded>>
            ELSE Back

Edit ==
    \/ Navigate \/ Escape
    \/ /\ ~draft /\ (focus.field >= 0 \/ "Properties" \in panels) /\ Did("Invalid")
       /\ draft' = TRUE /\ UNCHANGED <<selected, open, folded, focus, panels>>
    \/ /\ focus.field = -1
       /\ \E panel \in {"Properties", "Declaration"} \ panels :
             /\ Did(panel)
             /\ panels' = IF draft THEN panels
                          ELSE IF Mutant = "Exclusive" THEN panels \cup {panel} ELSE {panel}
       /\ selected' = IF step' = "Properties" /\ selected.field = -1
                      THEN At(selected.node, 0) ELSE selected
       /\ UNCHANGED <<open, folded, focus, draft>>

Next == IF open THEN Edit ELSE Browse
Spec == Init /\ [][Next]_vars

RequestedTarget == step \in {"Open", "Find"} =>
    open /\ selected = target /\ focus = target /\ selected.node \in Visible

NearestVisible == [][~draft /\ step' \in {"Next", "Previous"} =>
    LET dir == IF step' = "Next" THEN 1 ELSE -1
        distance(n) == dir * (n - selected.node)
        candidates == {n \in Visible : distance(n) > 0}
    IN IF candidates = {} THEN UNCHANGED <<selected, open, folded, focus, panels>>
       ELSE /\ open' /\ folded' = folded /\ selected'.node \in candidates
            /\ \A n \in candidates : distance(n) >= distance(selected'.node)
            /\ focus' = Heading(selected'.node) /\ panels' = {}]_vars

InvalidStays == [][draft /\ step' # "Escape" =>
    draft' /\ open' /\ UNCHANGED <<selected, focus, panels>>]_vars

ReturnRow == [][open /\ ((step' = "Map" /\ ~draft) \/
    (step' = "Escape" /\ ~draft /\ panels = {} /\ focus.field = -1)) =>
    /\ ~open' /\ selected'.node = selected.node /\ focus' = Heading(selected.node)
    /\ selected.node \in Visible' /\ panels' = {}]_vars

EscapeOrder == [][step' = "Escape" /\ (draft \/ panels # {} \/ focus.field >= 0) =>
    /\ open' /\ selected' = selected /\ ~draft'
    /\ IF draft THEN UNCHANGED <<focus, panels>>
       ELSE focus' = Heading(selected.node) /\ panels' = {}]_vars
Exclusive == ~draft /\ step \in {"Properties", "Declaration"} => panels = {step}
=============================================================================
