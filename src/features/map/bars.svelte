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
  const barWidth = $derived(detail ? map.openBarWidth : map.barWidth);
  const pixelsPerBit = $derived(barWidth / 32);
  const strips = $derived.by(() => {
    const searching = map.searching;
    const hideLabels = broken || barWidth <= 0;
    const localWidth = map.catalog ? sheet.width(node) : undefined;
    return words.map((word) => {
      const raw = blocksOf(fields, word);
      let shared = 0;
      if (raw.length > 1) {
        let seen = 0;
        for (const { column, bits } of raw) {
          const mask = (0xffffffff >>> (32 - bits)) << (column - 1);
          shared |= seen & mask;
          seen |= mask;
        }
      }
      const blocks = raw.map(({ field, column, bits }) => {
        const mask = shared ? (0xffffffff >>> (32 - bits)) << (column - 1) : 0;
        const overlaps = (shared & mask) !== 0;
        const { name, access } = fields[field] ?? { name: "", access: "none" };
        const isHit = searching && matchesField(name, map.parsed);
        const label =
          hideLabels || (map.catalog && !isHit) || (overlaps && !detail)
            ? ""
            : fieldLabel(name, bits * pixelsPerBit, map.measureLabel);
        const marked = isHit && label === name ? markText(label, map.parsed) : undefined;
        return {
          field,
          column,
          bits,
          access,
          overlaps,
          isHit,
          label,
          marked,
          short: barWidth > 0 && label !== name,
        };
      });
      return {
        word,
        hasRuler: detail || needsNumbers(word, sheet, localWidth),
        blocks,
        changed: changed.length ? blocksOf(changed, word) : [],
      };
    });
  });
</script>

<div class={["bars", { broken, detail, compact: map.catalog }]}>
  {#each strips as strip (strip.word.low)}
    {#if strip.hasRuler}
      <div class="numbers">
        <Ruler
          width={barWidth}
          numbers={strip.word.numbers}
          column={strip.word.column}
          bits={strip.word.bits}
        />
      </div>
    {/if}
    <div class="strip">
      <span class="track" style:--column={strip.word.column} style:--bits={strip.word.bits}></span>
      {#each strip.blocks as block (block.field)}
        <span
          class={[
            "block",
            { active: block.field === active, hit: block.isHit, overlaps: block.overlaps },
          ]}
          style:--column={block.column}
          style:--bits={block.bits}
          data-access={block.access}
          data-field={block.field}
          data-short={block.short ? "" : undefined}
        >
          {#if block.marked}
            <Marked parts={block.marked} onBar />
          {:else}
            {block.label}
          {/if}
        </span>
      {/each}
      {#if strip.changed.length}
        {#each strip.changed as { field, column, bits } (field)}
          <span
            class={["changed", changed[field]?.severity]}
            style:--column={column}
            style:--bits={bits}
          ></span>
        {/each}
      {/if}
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
  .block:hover {
    outline: 2px solid var(--bit-ink);
    outline-offset: -2px;
  }
  .block.active,
  .hit {
    --stroke-edge: 3px;
    outline: 2px solid var(--focus);
  }
  .block.active {
    outline-offset: -1px;
    box-shadow: inset 0 0 0 2px var(--bg);
  }
  .overlaps {
    align-self: end;
  }
  .overlaps[data-access="read"] {
    align-self: start;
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
  }
  .compact .overlaps[data-access="read"] {
    margin: 3px 1px 0 0;
  }
  @media (width < 720px) {
    .compact .numbers {
      transform: none;
    }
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
  .bars:not(.compact) .overlaps {
    height: calc(50% - 1px);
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
