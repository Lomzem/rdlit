<script lang="ts">
  import type { Snippet } from "svelte";
  import type { Changes } from "./changes.svelte.ts";

  let { changes, children }: { changes: Changes; children: Snippet } = $props();

  let input = $state<HTMLInputElement>();

  function choose() {
    const file = input?.files?.[0];
    if (input) input.value = "";
    if (file) changes.compareWithFile(file);
  }
</script>

<input
  bind:this={input}
  type="file"
  accept=".rdl,.srdl,text/plain"
  aria-label="Older file"
  hidden
  onchange={choose}
/>
<button data-version onclick={() => input?.click()}>{@render children()}</button>
