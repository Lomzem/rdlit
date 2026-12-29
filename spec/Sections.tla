----------------------------- MODULE Sections -----------------------------
EXTENDS Integers

\* READY is at the top level. CTRL is in a named section inside port[1].
\* A section key identifies a run. Two sections can have the same folder name.
\* Search starts with the register form closed.
CONSTANT Mutant
VARIABLES folded, rows, owner, draft, query, element, ctrl, step, target
vars == <<folded, rows, owner, draft, query, element, ctrl, step, target>>
Registers == {"READY", "CTRL"}
Sections == Registers \cup {"port"}
None == ""
Ancestors(reg) == IF reg = "CTRL" THEN {"CTRL", "port"} ELSE {"READY"}

\* RowList uses the hit list in Find, even when a parent is folded.
Visible(closed, hit) ==
    IF hit # None /\ Mutant # "FindSeesFolded" THEN {hit}
    ELSE {reg \in Registers : Ancestors(reg) \cap closed = {}}

Init ==
    /\ folded = {}
    /\ rows = Registers
    /\ owner = None
    /\ draft = None
    /\ query = None
    /\ element = 1
    /\ ctrl = [path |-> "port.CTRL", address |-> 256, folder |-> "Channel"]
    /\ step = "Init"
    /\ target = None

Did(action, item) == step' = action /\ target' = item

\* MapState.#finishRegister refuses to hide a box with an invalid range.
Fold(closed) ==
    LET hides == owner # None /\ Ancestors(owner) \cap closed # {}
        refused == hides /\ draft # None /\ Mutant # "InvalidStays"
    IN /\ folded' = IF refused THEN folded ELSE closed
       /\ owner' = IF hides /\ ~refused /\ Mutant # "OneOwner" THEN None ELSE owner
       /\ draft' = IF owner' = None THEN None ELSE draft
       /\ element' = IF Mutant = "ElementKept" THEN 0 ELSE element
       /\ UNCHANGED <<query, ctrl>>

Toggle(group) ==
    /\ group # "CTRL" \/ "port" \notin folded
    /\ Did("Toggle", group)
    /\ Fold(IF Mutant = "Independent" /\ group = "CTRL" THEN Sections
            ELSE IF group \in folded THEN folded \ {group} ELSE folded \cup {group})

\* MapState.reveal and open uncover the register and every enclosing section.
Uncover(reg, open) ==
    /\ Did(IF open THEN "Open" ELSE "Reveal", reg)
    /\ folded' = folded \ (IF Mutant = "Reachable" THEN {reg} ELSE Ancestors(reg))
    /\ owner' = IF open THEN reg ELSE owner
    /\ query' = None
    /\ UNCHANGED <<draft, element, ctrl>>

Find(reg) ==
    /\ owner = None
    /\ Did("Find", reg)
    /\ query' = reg
    /\ UNCHANGED <<folded, owner, draft, element, ctrl>>

\* Arranging.askFolder and moveTo settle before the next action.
Group ==
    /\ owner = None /\ folded = {} /\ ctrl.folder = "Channel"
    /\ Did("Group", "CTRL")
    /\ ctrl' = [ctrl EXCEPT !.folder = "Bus",
                            !.path = IF Mutant = "SameHardware" THEN "Bus.CTRL" ELSE @]
    /\ UNCHANGED <<folded, owner, draft, query, element>>

Browse ==
    \/ \E group \in Sections : Toggle(group)
    \/ Did("Collapse", None) /\ Fold(IF Mutant = "AllSections" THEN Registers ELSE Sections)
    \/ Did("Expand", None) /\ Fold({})
    \/ \E reg \in Registers :
          \/ Uncover(reg, FALSE)
          \/ draft = None /\ reg \in rows /\ Uncover(reg, TRUE)
          \/ Find(reg)
    \/ Group
    \/ /\ owner # None
       /\ IF draft = None
          THEN Did("Invalid", owner) /\ draft' = owner
          ELSE Did("Cancel", owner) /\ draft' = None
       /\ UNCHANGED <<folded, owner, query, element, ctrl>>

Next ==
    /\ IF query = None THEN Browse ELSE Uncover(query, TRUE)
    /\ rows' = Visible(folded', query')

Spec == Init /\ [][Next]_vars

FindSeesFolded == query # None => rows = {query}
Reachable == step \in {"Open", "Reveal"} => target \in rows
OneOwner ==
    /\ owner # None => owner \in rows
    /\ draft # None => owner = draft
InvalidStays == [][draft # None /\ step' # "Cancel" => draft' = draft /\ owner' = owner]_vars
AllSections ==
    /\ step = "Collapse" /\ draft = None => folded = Sections /\ rows = {}
    /\ step = "Expand" => folded = {} /\ rows = Registers
Independent == [][step' = "Toggle" => folded' \ {target'} = folded \ {target'}]_vars
ElementKept == element = 1
SameHardware == ctrl.path = "port.CTRL" /\ ctrl.address = 256
=============================================================================
