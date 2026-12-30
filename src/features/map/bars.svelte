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
    detail?: boolean;
    changed?: readonly Underline[];
  }

  let {
    map,
    sheet,
    node,
    fields,
    active = -1,
    broken = false,
    detail = false,
    changed = [],
  }: Props = $props();

  const words = $derived(wordsOf(sheet.width(node), sheet.isMsb0(node)));
  const pixelsPerBit = $derived(map.barWidth / 32);
</script>

<div class={["bars", { broken, detail, compact: map.catalog }]}>
  {#each words as word (word.low)}
    {const { numbers, column, bits } = $derived(word)}
    {const blocks = $derived(blocksOf(fields, word))}
    {#if detail || needsNumbers(word, sheet, map.catalog ? sheet.width(node) : undefined)}
      <div class="numbers"><Ruler width={map.barWidth} {numbers} {column} {bits} /></div>
    {/if}
    <div class="strip">
      <span class="track" style:--column={column} style:--bits={bits}></span>
      {#each blocks as { field, column, bits } (field)}
        {const overlaps = $derived(
          (detail || map.catalog) &&
            blocks.some(
              (other) =>
                other.field !== field &&
                other.column < column + bits &&
                column < other.column + other.bits,
            ),
        )}
        {const { name, access } = $derived(fields[field] ?? { name: "", access: "none" })}
        {const label = $derived(
          broken ? "" : fieldLabel(name, bits * pixelsPerBit, map.measureLabel),
        )}
        {const isHit = $derived(map.searching && matchesField(name, map.parsed))}
        <span
          class={["block", { active: field === active, hit: isHit, overlaps }]}
          style:--column={column}
          style:--bits={bits}
          data-access={access}
          data-field={field}
          data-short={!map.catalog && label === name ? undefined : ""}
        >
          {#if label === name && isHit}
            <Marked parts={markText(label, map.parsed)} onBar />
          {:else if map.catalog && !broken}
            <span class="field-name">{name}</span>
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
  .compact .track {
    background: var(--track);
    height: 20px;
  }
  .compact .block {
    margin-right: 1px;
    height: 20px;
    --stroke-ends: 1px;
  }
  .compact .overlaps {
    height: 9.5px;
    margin-bottom: 3px;
    align-self: end;
  }
  .compact .overlaps[data-access="read"] {
    margin: 3px 1px 0 0;
    align-self: start;
  }
  .field-name {
    display: block;
    height: 100%;
    overflow: hidden;
    opacity: 0;
  }
  .compact .block::after {
    height: 1px;
  }
  @media (width < 720px) {
    .compact .track,
    .compact .block {
      height: 12px;
    }
    .compact .overlaps {
      height: 5.5px;
      margin-bottom: 7px;
    }
    .compact .overlaps[data-access="read"] {
      margin-top: 7px;
    }
  }
  .detail .numbers {
    transform: none;
    height: 26px;
  }
  .detail .strip {
    grid-template-rows: 64px;
  }
  .detail .strip:not(:last-child) {
    margin-bottom: 12px;
  }
  .detail .track {
    height: 100%;
    background: repeating-linear-gradient(
      to right,
      var(--track) 0 calc(3.125% - 1px),
      var(--bg) calc(3.125% - 1px) 3.125%
    );
  }
  .detail .block {
    display: grid;
    align-items: center;
    height: 100%;
    font-weight: 500;
  }
  .detail .overlaps {
    height: calc(50% - 1px);
    align-self: end;
  }
  .detail .overlaps[data-access="read"] {
    align-self: start;
  }
  @media (width < 720px), (height <= 600px) {
    .detail .strip {
      grid-template-rows: 46px;
    }
    .detail .numbers {
      height: 21px;
    }
    .detail .block {
      margin-right: 1px;
    }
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
