------------------------- MODULE KeyboardReplay -------------------------
EXTENDS Keyboard, Sequences

\* Keep one browser journey short enough for the application shard.
Keys == <<"IME", "Prevented", "ArrowDown", "i", "r", "Escape", "Escape",
          "s", "i", "Escape", "e", "i", "Escape", "i", "Escape",
          "Enter", "Shift+Enter", "Enter", "Control+k", "Escape", "Escape",
          "Control+k", "Search", "Enter", "Escape", "ArrowUp", "r">>
VARIABLE remaining
Start == Init /\ remaining = Keys
Press ==
    /\ remaining # <<>>
    /\ Next
    /\ key' = Head(remaining)
    /\ remaining' = Tail(remaining)
=============================================================================
