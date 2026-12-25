<!-- The browser asks before the page goes away. Without the listener, the page can come back at once. -->
<svelte:window onbeforeunload={(event) => event.preventDefault()} />
