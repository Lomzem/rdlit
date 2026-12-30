<script lang="ts">
  import "./access.css";
  import type { Field, Sheet } from "#features/compile";
  import { markText, matchesField } from "./find.ts";
  import type { Underline } from "./change-marks.ts";
  import type { MapState } from "./map.svelte.ts";
  import Marked from "./marked.svelte";
  import Ruler from "./ruler.svelte";
  import { blocksOf, fieldLabel, needsNumbers, wordsOf } from "./strip.ts";

  interface Props {
    map: MapState;
    sheet: Sheet;
    node: number;
    fields: readonly Field[];
    active?: number;
    broken?: boolean;
    changed?: readonly Underline[];
  }

  let { map, sheet, node, fields, active = -1, broken = false, changed = [] }: Props = $props();

  const words = $derived(wordsOf(sheet.width(node), sheet.isMsb0(node)));
  const pixelsPerBit = $derived(map.barWidth / 32);
</script>

<div class={["bars", { broken }]}>
  {#each words as word (word.low)}
    {const { numbers, column, bits } = $derived(word)}
    {#if needsNumbers(word, sheet)}
      <div class="numbers"><Ruler width={map.barWidth} {numbers} {column} {bits} /></div>
    {/if}
    <div class="strip">
      <span class="track" style:--column={column} style:--bits={bits}></span>
      {#each blocksOf(fields, word) as { field, column, bits } (field)}
        {const { name, access } = $derived(fields[field] ?? { name: "", access: "none" })}
        {const label = $derived(
          broken ? "" : fieldLabel(name, bits * pixelsPerBit, map.measureLabel),
        )}
        {const isHit = $derived(map.searching && matchesField(name, map.parsed))}
        <span
          class={["block", { active: field === active, hit: isHit }]}
          style:--column={column}
          style:--bits={bits}
          data-access={access}
          data-field={field}
          data-short={label === name ? undefined : ""}
        >
          {#if label === name && isHit}
            <Marked parts={markText(label, map.parsed)} onBar />
          {:else}
            {label}
          {/if}
        </span>
      {/each}
      {#each blocksOf(changed, word) as { field, column, bits } (field)}
        <span
          class={["changed", changed[field]?.severity]}
          style:--column={column}
          style:--bits={bits}
        ></span>
      {/each}
    </div>
  {/each}
</div>

<style>
  .bars {
    min-width: 0;
  }
  .numbers {
    height: 18px;
    transform: translateY(-4px);
  }
  .strip:not(:last-child) {
    margin-bottom: 2px;
  }
  .strip {
    display: grid;
    grid-template-columns: repeat(32, minmax(0, 1fr));
    grid-template-rows: 26px;
    position: relative;
    isolation: isolate;
  }
  .track,
  .changed,
  .block {
    grid-row: 1;
    grid-column: var(--column) / span var(--bits);
  }
  .track {
    align-self: center;
    height: 1px;
    background: var(--line);
  }
  .block {
    align-self: center;
    margin-right: 2px;
    height: 22px;
    overflow: hidden;
    color: var(--bit-ink);
    font-size: var(--label-size);
    line-height: 22px;
    text-align: center;
    white-space: nowrap;
  }
  .changed {
    z-index: 1;
    height: 3px;
    margin: 0 2px;
    align-self: end;
    background: var(--change);
    pointer-events: none;
    transform: translateY(4px);
  }
  .breaking,
  .unknown {
    background: var(--bad);
  }
  [data-access="read"] {
    line-height: 24px;
  }
  [data-access="write"],
  [data-access="clear"] {
    line-height: 20px;
  }
  .block:hover,
  .active {
    outline: 2px solid var(--bit-ink);
    outline-offset: -2px;
  }
  .hit {
    --stroke-edge: 3px;
    outline: 2px solid var(--focus);
    outline-offset: 0;
  }
  .broken .block::before {
    position: absolute;
    inset: 0;
    background: repeating-linear-gradient(125deg, transparent 0 6px, var(--bg) 6px 8px);
    content: "";
  }
  .broken .block {
    opacity: 0.84;
  }
</style>
