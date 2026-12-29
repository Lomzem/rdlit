----------------------------- MODULE Inspector -----------------------------
EXTENDS Integers

\* One visible register with two fields. The first submitted edit passes to Edits.tla.
\* A draft here is complete, so leaving it and cancelling it have different effects.
CONSTANT Mutant
VARIABLES selected, panel, draft, sent, step
vars == <<selected, panel, draft, sent, step>>
Fields == 0..1
None == -1

Init ==
    /\ selected = None
    /\ panel = "closed"
    /\ draft = None
    /\ sent = None
    /\ step = "Init"

\* The visible selection changes. Hidden caret moves collapse into the selection on return.
Select(target) ==
    /\ target # selected
    /\ selected' = target
    /\ panel' = IF target = None /\ panel = "field" /\ Mutant # "FieldSelected"
                 THEN "closed" ELSE panel
    /\ draft' = IF Mutant = "DraftOwned" THEN draft ELSE None
    /\ sent' = draft
    /\ step' = "Select"

\* MapState.showProperties selects the first field if only the register was selected.
Show(scope) ==
    /\ panel' = scope
    /\ selected' = IF scope = "field" /\ selected = None THEN 0 ELSE selected
    /\ sent' = draft
    /\ draft' = None
    /\ step' = "Show"

Edit ==
    /\ panel = "field"
    /\ draft = None
    /\ draft' = selected
    /\ step' = "Edit"
    /\ UNCHANGED <<selected, panel, sent>>

\* MapState.escapeRegister first cancels the enum, then closes the inspector.
Escape ==
    /\ panel # "closed"
    /\ panel' = IF draft # None THEN panel ELSE "closed"
    /\ draft' = None
    /\ sent' = IF Mutant = "EscapeDiscards" THEN draft ELSE None
    /\ step' = "Escape"
    /\ UNCHANGED selected

Next ==
    /\ sent = None
    /\ \/ \E target \in Fields \cup {None} : Select(target)
       \/ \E scope \in {"register", "field"} : Show(scope)
       \/ Edit
       \/ Escape

Spec == Init /\ [][Next]_vars
FieldSelected == panel = "field" => selected \in Fields
DraftOwned == draft # None => panel = "field" /\ selected = draft
EscapeDiscards == step = "Escape" => sent = None
=============================================================================
