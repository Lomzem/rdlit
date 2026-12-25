<script lang="ts">
  import { TextBox, type Written } from "#features/source";
  import type { Changes } from "./changes.svelte.ts";

  let { changes }: { changes: Changes } = $props();

  const isPaste = $derived(changes.screen === "paste");
  const older = $derived(changes.shownText);

  let pasted = $state.raw<Written>();
</script>

<section aria-label={isPaste ? "Previous version" : older?.name}>
  <div class="bar">
    <span class="name">{isPaste ? "Previous version" : older?.name}</span>
    {#if isPaste}
      <button
        disabled={pasted?.isBlank !== false}
        onclick={() => changes.compareWithPaste(pasted?.read() ?? "")}
      >
        Compare
      </button>
    {:else}
      <button onclick={() => changes.open("versions")}>Versions</button>
    {/if}
    <button class="close" aria-label="Close" onclick={() => changes.escape()}>×</button>
  </div>
  {#if isPaste}
    <TextBox label="Previous version" onchange={(written) => (pasted = written)} />
  {:else if older}
    <TextBox label="Previous version" text={older.base.text} at={changes.issueAt} />
  {/if}
</section>

<style>
  section {
    display: grid;
    position: absolute;
    inset: calc(var(--axis) + 129px) var(--edge) calc(max(1, var(--strips)) * var(--strip))
      var(--inset);
    z-index: 5;
    grid-template: 46px minmax(0, 1fr) / minmax(0, 1fr);
    border-block: 1px solid var(--line);
    background: var(--bg);
  }
  .bar {
    display: flex;
    gap: 32px;
    align-items: center;
    min-width: 0;
    padding: 0 12px;
    background: var(--hover);
  }
  .name {
    flex: 1;
    overflow: hidden;
    font-size: 15px;
    font-weight: 500;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  button {
    height: 36px;
    color: var(--focus);
    font-size: 15px;
  }
  button:disabled {
    color: var(--quiet);
  }
  .close {
    width: 36px;
    padding: 0;
    font-size: 20px;
    text-align: center;
  }
  @media (width <= 1160px) {
    section {
      top: calc(var(--axis) + 125px);
    }
  }
  @media (width < 720px) {
    section {
      top: calc(var(--axis) + 67px);
      grid-template-rows: 42px minmax(0, 1fr);
    }
    .bar {
      gap: 4px;
      padding: 0 4px;
    }
    button {
      height: 44px;
      padding: 0 7px;
      font-size: 14px;
    }
    .close {
      width: 38px;
      font-size: 22px;
    }
    .name {
      font-size: 14px;
    }
  }
</style>
