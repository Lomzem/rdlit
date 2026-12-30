---------------------------- MODULE ViewReplay ----------------------------
EXTENDS View, Sequences

\* One browser journey, with only the inputs fixed. View computes each result.
Do(action) == <<action, None>>
Actions == <<Do("Fold"), <<"Open", At(1, 0)>>, Do("Invalid"),
             Do("Next"), Do("Map"), Do("Escape"), Do("Escape"),
             Do("Previous"), Do("Next"), Do("Next"), Do("Previous"), Do("Next"),
             Do("Properties"), Do("Escape"), Do("Escape"), Do("Escape"),
             <<"Open", Heading(3)>>, Do("Shortcut"), Do("Escape"), Do("Escape"),
             <<"Open", Heading(3)>>,
             Do("Properties"), Do("Invalid"), Do("Declaration"),
             Do("CloseProperties"), Do("RegisterScope"), Do("Escape"),
             Do("Declaration"), Do("Properties"), Do("Declaration"), Do("Escape"), Do("Map"),
             <<"Find", At(2, 1)>>, Do("Escape"), Do("Escape"),
             <<"Open", At(2, 1)>>, Do("Invalid"), Do("Declaration"), Do("Escape"),
             Do("Valid"), Do("Declaration"), Do("Invalid"), Do("Declaration"), Do("Escape"),
             Do("Valid"), Do("Declaration"), Do("Escape"), Do("Escape")>>
VARIABLE remaining
Start == Init /\ remaining = Actions
Act ==
    /\ remaining # <<>>
    /\ Next
    /\ <<step', target'>> = Head(remaining)
    /\ remaining' = Tail(remaining)
=============================================================================
