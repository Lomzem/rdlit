<script lang="ts">
  import type { Changes } from "./changes.svelte.ts";
  import FileButton from "./file-button.svelte";

  let { changes }: { changes: Changes } = $props();

  const { choice, undoing } = $derived(changes);
  const trouble = $derived(choice.trouble);
  const refusal = $derived(undoing.refusal);
</script>

{#snippet words(all: readonly string[])}
  <span class="fact">
    {#each all as word, index (index)}<span>{word}</span>{/each}
  </span>
{/snippet}

<div class={["strip", { trouble: (trouble ?? refusal) && !choice.reading }]} role="status">
  {#if choice.reading}
    {@render words(["◷", choice.reading.name, "·", "Reading…"])}
    <button onclick={() => choice.cancel()}>Cancel</button>
  {:else if refusal}
    {@render words(refusal)}
    <button onclick={() => undoing.forget()}>Cancel</button>
  {:else if trouble}
    {@render words(trouble.words)}
    {#if trouble.canAllow}<button onclick={() => choice.allow()}>Allow…</button>{/if}
    {#if trouble.older && changes.screen !== "older"}
      <button onclick={() => changes.open("older")}>View source</button>
    {/if}
    {#if changes.screen !== "versions"}
      <button onclick={() => changes.open("versions")}>Versions</button>
    {/if}
    {#if !trouble.older}<FileButton {changes}>File…</FileButton>{/if}
  {:else}
    <span class="fact"></span>
    <button onclick={() => changes.escape()}>Close <kbd>Esc</kbd></button>
  {/if}
</div>

<style>
  .strip {
    display: flex;
    position: absolute;
    right: var(--edge);
    bottom: 0;
    left: var(--inset);
    z-index: 6;
    gap: 22px;
    align-items: flex-start;
    height: var(--strip);
    padding-top: 25px;
    border-top: 1px solid var(--line);
    background: var(--bg);
    line-height: 22px;
  }
  .fact {
    display: flex;
    flex: 1;
    gap: 15px;
    min-width: 0;
  }
  .trouble .fact {
    color: var(--bad);
  }
  .strip :global(button) {
    flex: none;
    min-height: 24px;
    color: var(--focus);
  }
  kbd {
    margin-left: 11px;
    font: inherit;
  }
  @media (width < 720px) {
    .strip {
      flex-wrap: wrap;
      gap: 6px 8px;
      align-content: center;
      padding: 0 0 6px;
      font-size: 14px;
    }
    .fact {
      flex: 1 0 100%;
      flex-wrap: wrap;
      gap: 0 15px;
    }
    .strip :global(button) {
      min-height: 44px;
      padding: 0 2px 0 5px;
    }
  }
</style>
