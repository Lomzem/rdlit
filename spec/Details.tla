----------------------------- MODULE Details -----------------------------
EXTENDS Integers, Sequences

\* One byte, two explicitly placed read-write fields. HIGH occupies physical bits 7:6.
\* The worker settles each accepted edit before the next action. Edits covers the queue.
CONSTANT Mutant
VARIABLES msb0, saved, undo, key, input, preview, error, step
vars == <<msb0, saved, undo, key, input, preview, error, step>>

Initial == [regId |-> "CTRL", regName |-> "Control", regDesc |-> "Control register",
            fieldId |-> "LOW", fieldName |-> "Lower", fieldDesc |-> "Lower field",
            bits |-> <<1, 0>>]
Labels == [regId |-> "CSR", regName |-> "Status", regDesc |-> "Status register",
           fieldId |-> "MODE", fieldName |-> "Mode", fieldDesc |-> "Mode field"]
Physical(pair) == IF msb0 THEN <<7 - pair[1], 7 - pair[2]>> ELSE pair

Init ==
    /\ msb0 \in BOOLEAN
    /\ saved = Initial
    /\ undo = <<>>
    /\ key = ""
    /\ input = ""
    /\ preview = saved.bits
    /\ error = FALSE
    /\ step = "Init"

\* Editing.type and bitsTrial. The draft has the numbers the user typed.
Type(k, value) ==
    /\ Len(undo) < 3
    /\ key \in {"", k}
    /\ key' = k
    /\ input' = value
    /\ LET bits == IF k # "bits" THEN saved.bits
                   ELSE IF Mutant = "PreviewNumbering" THEN value ELSE Physical(value)
       IN /\ error' = (bits[1] >= 6 /\ Mutant # "OverlapRejected")
          /\ preview' = IF error' THEN saved.bits ELSE bits
    /\ step' = "Type"
    /\ UNCHANGED <<saved, undo, msb0>>

Clear ==
    /\ key' = ""
    /\ input' = ""
    /\ preview' = saved'.bits
    /\ error' = FALSE

\* Editing.commit keeps an invalid draft. The successful edit is one undo step.
Apply ==
    /\ key # ""
    /\ step' = "Apply"
    /\ IF error THEN UNCHANGED <<saved, undo, key, input, preview, error>>
       ELSE /\ LET target == IF Mutant = "OnlyRequested" /\ key = "fieldName" THEN "regName" ELSE key
               IN saved' = [saved EXCEPT ![target] = IF key = "bits" THEN preview ELSE input]
            /\ undo' = <<saved>> \o undo
            /\ Clear

Cancel ==
    /\ key # ""
    /\ step' = "Cancel"
    /\ saved' = IF Mutant = "DraftLocal" THEN [saved EXCEPT !.bits = preview] ELSE saved
    /\ UNCHANGED undo
    /\ Clear

Undo ==
    /\ key = "" /\ undo # <<>>
    /\ step' = "Undo"
    /\ saved' = IF Mutant = "UndoRestores" THEN saved ELSE Head(undo)
    /\ undo' = Tail(undo)
    /\ Clear

Next ==
    \/ \E k \in DOMAIN Labels : saved[k] # Labels[k] /\ Type(k, Labels[k])
    \/ \E pair \in (IF msb0 THEN {<<3, 5>>, <<1, 4>>} ELSE {<<4, 2>>, <<6, 3>>}) :
         Physical(pair) # saved.bits /\ Type("bits", pair)
    \/ (Apply \/ Cancel \/ Undo) /\ UNCHANGED msb0

Spec == Init /\ [][Next]_vars

PreviewNumbering ==
    IF key = "bits" /\ ~error THEN Physical(preview) = input ELSE preview = saved.bits
OverlapRejected ==
    /\ saved.bits[1] < 6
    /\ error = (key = "bits" /\ Physical(input)[1] >= 6)
DraftLocal ==
    [][step' \in {"Type", "Cancel"} \/ (step' = "Apply" /\ error)
       => /\ UNCHANGED <<saved, undo>>
          /\ (step' = "Cancel" => key' = "")
          /\ (step' = "Apply" => UNCHANGED <<key, input>>)]_vars
OnlyRequested ==
    [][step' = "Apply" /\ ~error =>
        /\ key' = ""
        /\ saved' = [saved EXCEPT ![key] = IF key = "bits" THEN Physical(input) ELSE input]
        /\ undo' = <<saved>> \o undo]_vars
UndoRestores == [][step' = "Undo" => saved' = Head(undo) /\ undo' = Tail(undo)]_vars
=============================================================================
