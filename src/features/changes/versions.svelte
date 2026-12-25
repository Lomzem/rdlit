<script lang="ts">
  import type { Changes } from "./changes.svelte.ts";
  import FileButton from "./file-button.svelte";
  import VersionRow from "./version-row.svelte";

  let { changes }: { changes: Changes } = $props();

  const { choice } = $derived(changes);
</script>

<div class="viewport">
  {#each changes.versions as version (version.label)}
    <VersionRow {changes} {version} />
  {/each}
  <div class="row">
    <FileButton {changes}><span class="label">Another file…</span></FileButton>
  </div>
  <button class="row" onclick={() => changes.open("paste")}>
    <span class="label">Paste…</span>
  </button>
  {#if choice.current}
    <button class="row" onclick={() => changes.open("older")}>
      <span class="label">View source <span class="detail">{choice.current.name}</span></span>
    </button>
  {/if}
</div>

<style>
  .viewport {
    min-height: 0;
    overflow: hidden auto;
    scrollbar-width: none;
  }
  .viewport :global(button) {
    width: 100%;
  }
  .row,
  .row :global(button) {
    display: grid;
    grid-template-columns: var(--name) minmax(0, 1fr);
    align-items: center;
    min-height: 54px;
  }
  .viewport :global(button:focus-visible),
  .viewport :global(button:hover) {
    outline: none;
    background: var(--hover);
  }
  .viewport :global(button:focus-visible) {
    box-shadow: inset 0 -1px var(--focus);
  }
  .label {
    display: flex;
    justify-content: space-between;
    padding: 0 24px 0 8px;
  }
  .detail {
    color: var(--quiet);
    font-size: 13px;
  }
  @media (width < 720px) {
    .row,
    .row :global(button) {
      grid-template-columns: minmax(0, 1fr);
    }
    .label {
      padding: 0 8px;
    }
  }
</style>
