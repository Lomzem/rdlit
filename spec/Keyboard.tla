------------------------------ MODULE Keyboard ------------------------------
EXTENDS Integers

\* An open register with two fields in display order. One key at a time,
\* after focus settles. Commands retains its opener until Escape or execution.
CONSTANT Mutant
VARIABLES key, field, focus, commands
vars == <<key, field, focus, commands>>

Init ==
    /\ key = "Init"
    /\ field = 0
    /\ focus = "register"
    /\ commands = "closed"

\* register-row.navigate and cells.moveInFields
Move ==
    /\ \/ /\ focus = "register"
          /\ key' \in {"ArrowDown", "ArrowUp"}
       \/ /\ focus \in {"name", "reset"}
          /\ key' \in {"Enter", "Shift+Enter"}
    /\ LET next == field + (IF key' \in {"ArrowDown", "Enter"} THEN 1 ELSE -1)
       IN /\ field' = IF next \in 0..1 \/ Mutant = "Vertical" THEN next ELSE field
          /\ focus' = IF next \in 0..1 THEN focus ELSE "register"

\* keys.nameOf/placesOf and MapState.jump. The same letters can be local.
Jump ==
    /\ focus = "register"
    /\ key' \in {"Enter", "i", "r", "s", "e"}
    /\ focus' = CASE key' \in {"Enter", "i"} -> "name"
                  [] key' = "r" -> "reset"
                  [] key' = "s" -> "select"
                  [] OTHER -> "menu"
    /\ field' = IF Mutant = "JumpTarget" THEN 0 ELSE field

Local ==
    /\ key' \in CASE focus = "register" -> {"IME", "Prevented"}
                  [] focus = "name" -> {"r"}
                  [] focus \in {"select", "menu", "trigger"} -> {"i"}
                  [] OTHER -> {}
    /\ focus' = CASE Mutant = "LocalKeys" -> "reset"
                  [] focus = "name" -> "draft"
                  [] OTHER -> focus
    /\ UNCHANGED field

\* MapState.escapeRegister cancels a draft before returning to the heading.
Escape ==
    /\ focus # "register"
    /\ key' = "Escape"
    /\ focus' = CASE focus = "draft" -> "name"
                  [] focus = "menu" -> "trigger"
                  [] OTHER -> "register"
    /\ field' = IF Mutant = "EscapeKeepsField" THEN 0 ELSE field

Palette ==
    \/ /\ commands = "closed"
       /\ focus \in {"register", "name", "reset"}
       /\ key' = "Control+k"
       /\ commands' = "open"
       /\ UNCHANGED <<field, focus>>
    \/ /\ commands = "open"
       /\ focus = "register"
       /\ key' = "Search"
       /\ commands' = "reset"
       /\ UNCHANGED <<field, focus>>
    \/ /\ commands # "closed"
       /\ key' \in IF commands = "reset" THEN {"Enter", "Escape"} ELSE {"Escape"}
       /\ commands' = "closed"
       /\ focus' = IF key' = "Enter" /\ Mutant # "CommandTarget" THEN "reset" ELSE focus
       /\ UNCHANGED field

Next ==
    \/ Palette
    \/ /\ commands = "closed"
       /\ UNCHANGED commands
       /\ Move \/ Jump \/ Local \/ Escape

Spec == Init /\ [][Next]_vars
Vertical == [][(commands = "closed" /\ (key' \in {"ArrowDown", "ArrowUp"} \/
               (focus \in {"name", "reset"} /\ key' \in {"Enter", "Shift+Enter"}))) =>
    /\ field' \in 0..1
    /\ IF key' \in {"ArrowDown", "Enter"} THEN field' = 1 ELSE field' = 0
    /\ focus' = (IF field' = field THEN "register" ELSE focus)]_vars
LocalKeys == [][(commands = "closed" /\ (key' \in {"IME", "Prevented"} \/
                    (focus # "register" /\ key' \in {"r", "i"}))) =>
    field' = field /\ focus' = (IF focus = "name" THEN "draft" ELSE focus)]_vars
JumpTarget == [][(focus = "register" /\ commands = "closed" /\
    key' \in {"Enter", "i", "r", "e", "s"}) => field' = field /\ focus' # "register"]_vars
EscapeKeepsField == [][(key' = "Escape" /\ commands = "closed") =>
    /\ field' = field
    /\ (focus = "draft" => focus' = "name")
    /\ (focus \in {"name", "select", "reset", "trigger"} => focus' = "register")]_vars
CommandTarget == [][(commands # "closed" /\ key' \in {"Enter", "Escape"}) =>
    commands' = "closed" /\ field' = field /\ focus' = (IF key' = "Enter" THEN "reset" ELSE focus)]_vars
=============================================================================
