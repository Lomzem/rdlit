<script lang="ts">
  import type { Sheet } from "#features/compile";
  import type { MapState } from "./map.svelte.ts";

  let { map, sheet, row }: { map: MapState; sheet: Sheet; row: number } = $props();

  const node = $derived(map.rows?.node(row) ?? 0);
  const height = $derived(map.rows?.bodyHeight(row) ?? 0);
  const { arranging } = $derived(map.host);
  const isChosen = $derived(arranging.chosen.includes(node));

  async function pick() {
    arranging.toggle(node);
    if (map.openNode < 0) await map.focusRegister(node);
  }
</script>

{#if map.openNode !== node}
  <button
    class={["pick", { chosen: isChosen }]}
    style:--row-height="{height}px"
    aria-label="Select {sheet.name(node)}"
    aria-pressed={isChosen}
    tabindex="-1"
    onclick={pick}
  >
    {isChosen ? "✓" : "□"}
  </button>
{/if}
{#if !map.searching}
  <button
    class="insert"
    aria-label="Add register after {sheet.name(node)}"
    tabindex="-1"
    onclick={() => arranging.askRegister(node)}
  >
    + Register
  </button>
{/if}

<style>
  .pick {
    position: absolute;
    top: calc(100% - var(--row-height) + 6px);
    left: -24px;
    z-index: 1;
    width: 24px;
    height: 30px;
    background: var(--bg);
    color: var(--focus);
    font-size: 20px;
    opacity: 0;
    text-align: center;
  }
  .pick:hover {
    background: var(--hover);
  }
  :global(section:is(:hover, :focus-within)) .pick,
  .chosen {
    opacity: 1;
  }
  .chosen {
    background: none;
    font-size: 16px;
  }
  .insert {
    position: absolute;
    top: 100%;
    left: 25%;
    z-index: 4;
    height: 16px;
    padding: 0 8px;
    background: var(--bg);
    color: var(--focus);
    font-size: 13px;
    line-height: 16px;
    opacity: 0;
    transform: translateY(-50%);
  }
  .insert:hover {
    opacity: 1;
  }
  @media (width < 720px) {
    .pick {
      top: calc(100% - var(--row-height) + 2px);
      right: 42px;
      left: auto;
      background: none;
    }
    .insert {
      display: none;
    }
  }
</style>
