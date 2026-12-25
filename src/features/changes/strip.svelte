<script lang="ts">
  import BottomStrip from "#lib/ui/bottom-strip.svelte";
  import type { Changes } from "./changes.svelte.ts";
  import FileButton from "./file-button.svelte";

  interface Props {
    changes: Changes;
    /** How many strips are below it. */
    level: number;
  }

  let { changes, level }: Props = $props();

  const { choice, undoing } = $derived(changes);
  const { reading } = $derived(choice);
  const refusal = $derived(reading ? undefined : undoing.refusal);
  const trouble = $derived(reading || refusal ? undefined : choice.trouble);
  const words = $derived(
    reading ? ["◷", reading.name, "·", "Reading…"] : (refusal ?? trouble?.words ?? []),
  );
</script>

<BottomStrip {level} isBad={(refusal ?? trouble) !== undefined}>
  {#snippet fact()}
    {#each words as word, index (index)}<span>{word}</span>{/each}
  {/snippet}
  {#snippet actions()}
    {#if reading}
      <button onclick={() => choice.cancel()}>Cancel</button>
    {:else if refusal}
      <button onclick={() => undoing.forget()}>Cancel</button>
    {:else if trouble}
      {#if trouble.canAllow}<button onclick={() => choice.allow()}>Allow…</button>{/if}
      {#if trouble.older && changes.screen !== "older"}
        <button onclick={() => changes.open("older")}>View source</button>
      {/if}
      {#if changes.screen !== "versions"}
        <button onclick={() => changes.open("versions")}>Versions</button>
      {/if}
      {#if !trouble.older}<FileButton {changes}>File…</FileButton>{/if}
    {:else}
      <button onclick={() => changes.escape()}>Close <kbd>Esc</kbd></button>
    {/if}
  {/snippet}
</BottomStrip>

<style>
  kbd {
    margin-left: 11px;
    font: inherit;
  }
</style>
