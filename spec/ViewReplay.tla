---------------------------- MODULE ViewReplay ----------------------------
EXTENDS View, Sequences

\* One browser journey, with only the inputs fixed. View computes each result.
Do(action) == <<action, None>>
Actions == <<Do("Fold"), <<"Open", At(1, 0)>>, Do("Invalid"),
             Do("Next"), Do("Map"), Do("Escape"), Do("Escape"),
             Do("Previous"), Do("Next"), Do("Next"), Do("Previous"), Do("Next"),
             Do("Properties"), Do("Invalid"), Do("Declaration"), Do("Escape"),
             Do("Declaration"), Do("Properties"), Do("Declaration"), Do("Escape"), Do("Map"),
             <<"Find", At(2, 1)>>, Do("Escape"), Do("Escape")>>
VARIABLE remaining
Start == Init /\ remaining = Actions
Act ==
    /\ remaining # <<>>
    /\ Next
    /\ <<step', target'>> = Head(remaining)
    /\ remaining' = Tail(remaining)
=============================================================================
