<script lang="ts">
  import type { Changes } from "./changes.svelte.ts";
  import FileButton from "./file-button.svelte";

  let { changes }: { changes: Changes } = $props();

  const { choice } = $derived(changes);
  const trouble = $derived(choice.trouble);
</script>

<div class={["strip", { trouble: trouble && !choice.reading }]} role="status">
  {#if choice.reading}
    <span class="fact">◷ <b>{choice.reading.name}</b> <span>Reading…</span></span>
    <button onclick={() => choice.cancel()}>Cancel</button>
  {:else if trouble}
    <span class="fact">
      <b>{trouble.name}</b>
      {#if trouble.place}<span class="place">{trouble.place}</span>{/if}
      <span>{trouble.fact}</span>
    </span>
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
  b {
    font-weight: 400;
  }
  .place {
    font-family: var(--font-number);
    font-size: 14px;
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
      gap: 0 22px;
      align-content: center;
      padding: 0;
      font-size: 14px;
    }
    .fact {
      flex: 1 0 100%;
      flex-wrap: wrap;
      gap: 0 12px;
    }
    .strip :global(button) {
      min-height: 40px;
    }
  }
</style>
