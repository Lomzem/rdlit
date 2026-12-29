<script lang="ts">
  import type { Sheet } from "#features/compile";
  import type { MapState } from "./map.svelte.ts";

  let { map, sheet, row }: { map: MapState; sheet: Sheet; row: number } = $props();

  const node = $derived(map.rows?.node(row) ?? 0);
  const { arranging } = $derived(map.host);
  const isChosen = $derived(arranging.chosen.includes(node));

  async function pick() {
    arranging.toggle(node);
    if (map.openNode < 0) await map.focusRegister(node);
  }
</script>

{#if map.openNode !== node}
  <button
    class={{ chosen: isChosen }}
    style:--folder-height="{map.rows?.hasFolder(row) ? map.frame.heights.folder : 0}px"
    aria-label="Select {sheet.name(node)}"
    aria-pressed={isChosen}
    tabindex="-1"
    onclick={pick}
  >
    {isChosen ? "✓" : "□"}
  </button>
  {#if !map.searching && !arranging.hasQuestion}
    <button
      class="insert"
      aria-label="Add register after {sheet.name(node)}"
      title="Add register after {sheet.name(node)}"
      tabindex="-1"
      onclick={() => arranging.askRegister(node)}
    >
      +
    </button>
  {/if}
{/if}

<style>
  button {
    position: absolute;
    bottom: 6px;
    left: 0;
    width: var(--gutter);
    height: 30px;
    visibility: hidden;
    background: var(--bg);
    color: var(--focus);
    font-size: 20px;
    text-align: center;
  }
  button:hover {
    background: var(--hover);
  }
  .insert {
    left: calc(-1 * min(var(--inset), 24px));
    width: min(var(--inset), 24px);
    font-weight: 600;
  }
  .chosen {
    visibility: visible;
    background: var(--hover);
    font-size: 16px;
  }
  @media (width >= 720px) and (hover: hover) {
    :global(section:is(:hover, :focus-within)) button {
      visibility: visible;
    }
  }
  @media (width < 720px) {
    .chosen {
      top: var(--folder-height);
      bottom: auto;
    }
  }
</style>
