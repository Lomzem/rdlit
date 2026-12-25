<script lang="ts">
  import type { Field } from "#features/compile";
  import { markText, matchesField } from "./find.ts";
  import type { MapState } from "./map.svelte.ts";
  import Marked from "./marked.svelte";
  import Ruler from "./ruler.svelte";
  import { blocksOf, fieldLabel, wordsOf } from "./strip.ts";

  interface Props {
    map: MapState;
    width: number;
    fields: readonly Field[];
    active?: number;
    broken?: boolean;
  }

  let { map, width, fields, active = -1, broken = false }: Props = $props();

  const words = $derived(wordsOf(width));
  const pixelsPerBit = $derived(map.barWidth / 32);
</script>

<div class={["bars", { broken }]}>
  {#each words as word (word.low)}
    {#if words.length > 1 && word.low > 0}
      <div class="numbers"><Ruler width={map.barWidth} low={word.low} /></div>
    {/if}
    <div class="strip">
      <span class="track" style:--column={33 - word.bits} style:--bits={word.bits}></span>
      {#each blocksOf(fields, word) as { field, column, bits } (field)}
        {const { name, access } = $derived(fields[field] ?? { name: "", access: "none" })}
        {const label = $derived(
          broken ? "" : fieldLabel(name, bits * pixelsPerBit, map.measureLabel),
        )}
        <span
          class={[
            "block",
            access,
            { active: field === active, hit: map.searching && matchesField(name, map.parsed) },
          ]}
          style:--column={column}
          style:--bits={bits}
          data-field={field}
          data-short={label === name ? undefined : ""}
        >
          {#if label === name}
            <Marked parts={markText(label, map.parsed)} onBar />
          {:else}
            {label}
          {/if}
        </span>
      {/each}
    </div>
  {/each}
</div>

<style>
  .bars {
    --stroke-ends: 3px;
    --dash: 3px;
  }
  .numbers {
    height: 18px;
    transform: translateY(-4px);
  }
  .numbers ~ .strip:not(:last-child) {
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
  .block {
    grid-row: 1;
    grid-column: var(--column) / span var(--bits);
  }
  .track {
    background: var(--track);
  }
  .block {
    position: relative;
    margin-right: 2px;
    overflow: hidden;
    background: var(--bit);
    box-shadow:
      2px 0 light-dark(transparent, var(--bg)),
      inset 0 0 0 1px light-dark(var(--block-edge, var(--bit-edge)), transparent);
    color: var(--bit-ink);
    font-size: var(--label-size);
    line-height: 26px;
    text-align: center;
    white-space: nowrap;
  }
  .read,
  .none {
    --block-edge: var(--read-edge);
    background: var(--read);
  }
  .read {
    line-height: 28px;
  }
  .write,
  .clear {
    line-height: 24px;
  }
  .read::after,
  .write::after,
  .clear::after {
    position: absolute;
    inset: var(--stroke-edge) var(--stroke-ends) auto;
    height: 2px;
    background: var(--bit-ink);
    content: "";
  }
  .write::after,
  .clear::after {
    top: auto;
    bottom: var(--stroke-edge);
  }
  .clear::after {
    background: repeating-linear-gradient(
      to right,
      var(--bit-ink) 0 var(--dash),
      transparent var(--dash) calc(var(--dash) + 2px)
    );
  }
  .block:hover,
  .active {
    outline: 2px solid var(--bit-ink);
    outline-offset: -4px;
  }
  .hit {
    --stroke-edge: 3px;
    outline: 2px solid var(--focus);
    outline-offset: -2px;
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
  @media (width < 960px) {
    .bars {
      --stroke-ends: 1px;
      --dash: 2px;
    }
  }
</style>
