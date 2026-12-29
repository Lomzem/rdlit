----------------------------- MODULE Resets -----------------------------
EXTENDS Integers, Sequences

\* One two-bit field. Each edit settles before the next one starts.
\* history holds the requested source versions. field holds the compiled reset.
CONSTANT Mutant
VARIABLES history, position, field, step
vars == <<history, position, field, step>>
Current == history[position]
Members == {"run", "idle"}
Numbers == {"0", "1", "2"}
Choices == Members \cup Numbers \cup {"unset"}
Unset == -1

Read(text) ==
    LET choice == text.choice IN
    [source |-> IF choice \in Members THEN choice ELSE "",
     value |-> CASE choice = "run" -> text.run
                 [] choice \in {"idle", "2"} -> 2
                 [] choice = "1" -> 1
                 [] choice = "0" -> 0
                 [] OTHER -> Unset]

Init ==
    /\ history = <<[run |-> 0, choice |-> "unset"]>>
    /\ position = 1
    /\ field = Read(Current)
    /\ step = "Init"

\* documents/history.ts: edit drops the redo branch. Keep at most three edits.
Write(text) ==
    /\ position <= 3
    /\ history' = Append(SubSeq(history, 1, position), text)
    /\ position' = position + 1

\* A reset MapEdit chooses a member, writes a number or clears the reset.
Choose(choice) ==
    /\ choice # Current.choice
    /\ step' = choice
    /\ LET text == [Current EXCEPT !.choice = choice]
           next == Read(text)
       IN /\ Write(text)
          /\ field' = CASE Mutant = "MemberChosen" /\ choice \in Members /\ next.value = field.value -> field
                        [] Mutant = "NumberDetaches" /\ choice \in Numbers /\ next.value = field.value -> field
                        [] Mutant = "UnsetDistinct" /\ next.value = 0 -> [next EXCEPT !.value = Unset]
                        [] OTHER -> next

\* An enum MapEdit changes run between 0 and 1. idle stays at 2.
Renumber ==
    /\ step' = "Renumber"
    /\ LET run == 1 - Current.run
           linked == IF Mutant = "OnlyLinked" THEN field.value = Current.run ELSE field.source = "run"
       IN /\ Write([Current EXCEPT !.run = run])
          /\ field' = IF linked /\ Mutant # "MemberFollows" THEN [field EXCEPT !.value = run] ELSE field

\* documents/history.ts: undoLast and redoLast restore the text, then the compiler reads it.
Travel(to, name) ==
    /\ to \in DOMAIN history
    /\ step' = name
    /\ position' = to
    /\ UNCHANGED history
    /\ LET restored == Read(history[to]) IN
       field' = IF Mutant = "RestoresReset" THEN [restored EXCEPT !.source = ""] ELSE restored

Next ==
    \/ \E choice \in Choices : Choose(choice)
    \/ Renumber
    \/ Travel(position - 1, "Undo")
    \/ Travel(position + 1, "Redo")

Spec == Init /\ [][Next]_vars

MemberChosen ==
    Current.choice \in Members =>
        /\ field.source = Current.choice
        /\ field.value = IF Current.choice = "run" THEN Current.run ELSE 2
NumberDetaches == Current.choice \in Numbers => field = Read(Current)
UnsetDistinct == (field.value = Unset) <=> (Current.choice = "unset")
MemberFollows == step = "Renumber" /\ Current.choice = "run" => field.value # Read(history[position - 1]).value
OnlyLinked == step = "Renumber" /\ Current.choice # "run" => field = Read(history[position - 1])
RestoresReset == step \in {"Undo", "Redo"} => field = Read(Current)
=============================================================================
