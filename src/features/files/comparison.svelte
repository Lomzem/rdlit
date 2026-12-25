<script lang="ts">
  import VirtualList from "#lib/ui/virtual-list.svelte";
  import { MapPanel, ThumbnailBars, type MapState, type Thumbnail } from "#features/map";
  import type { Comparison } from "./comparison.svelte.ts";
  import { timeOf } from "./facts.ts";
  import { shortened, type Hunk } from "./hunks.ts";

  /** What a place in the text belongs to. */
  export interface Owner {
    readonly line: number;
    readonly register: string | undefined;
    readonly field: string | undefined;
    readonly bars: Thumbnail["bars"];
  }

  interface Props {
    comparison: Comparison;
    name: string;
    map: MapState;
    ownerAt: (position: number) => Owner;
    onapply: () => void;
    onclose: () => void;
  }

  let { comparison, name, map, ownerAt, onapply, onclose }: Props = $props();

  const number = new Intl.NumberFormat("en-US");

  let bodyHeight = $state(0);

  const count = $derived(comparison.hunks?.length ?? 0);

  /** The register and what differs in it, or the line of a text that belongs to none. */
  function describe({ from, property = "", isEndings }: Hunk) {
    if (isEndings) return { title: property, detail: "", bars: [] };
    const { line, register, field, bars } = ownerAt(from);
    if (register === undefined) return { title: `Line ${line}`, detail: property, bars };
    const what = property || `Line ${line}`;
    return { title: register, detail: field ? `${field} ${what}` : what, bars };
  }
</script>

{#snippet choice(hunk: Hunk, isDisk: boolean)}
  {const text = $derived(isDisk ? hunk.theirs : hunk.mine)}
  <button
    aria-pressed={comparison.isTaken(hunk) === isDisk}
    title={text.slice(0, 1000)}
    onclick={() => comparison.take(hunk, isDisk)}
  >
    {isDisk ? "Disk" : "Current"} <span class="value">{shortened(text)}</span>
  </button>
{/snippet}

{#snippet row(hunk: Hunk)}
  {const { title, detail, bars } = $derived(describe(hunk))}
  <div class="row">
    <span class="name">{title}</span>
    {#if bars.length > 0}
      <div><ThumbnailBars {bars} isLarge /></div>
    {/if}
    <span class="detail">{detail}</span>
    <div class="choices" role="group" aria-label="{title} {detail}">
      {@render choice(hunk, false)}
      {@render choice(hunk, true)}
    </div>
  </div>
{/snippet}

<MapPanel
  {map}
  label="Compare {name}"
  {bodyHeight}
  isReady={comparison.hunks !== undefined}
  {onapply}
  {onclose}
>
  {#snippet title()}
    <h2>{name}</h2>
    {#if comparison.versions.time}
      <span aria-hidden="true">·</span>
      <time datetime={comparison.versions.time.toISOString()}>
        {timeOf(comparison.versions.time)}
      </time>
    {/if}
    {#if comparison.hunks}
      <span class="count">
        {number.format(count)}
        {count === 1 ? "difference" : "differences"}
      </span>
    {/if}
  {/snippet}
  <VirtualList
    items={comparison.hunks ?? []}
    keyOf={(hunk) => hunk}
    estimate={map.frame.phone ? 158 : 94}
    {row}
    label="Differences"
    bind:height={bodyHeight}
  />
</MapPanel>

<style>
  .count {
    overflow: hidden;
    color: var(--quiet);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(
        0,
        calc(100% - var(--name) + var(--text-inset) + 1px)
      );
    column-gap: calc(var(--name-gap) + 2px);
    align-items: center;
    padding: 12px 0 6px var(--text-inset);
  }
  .name,
  .detail {
    overflow: hidden;
    line-height: 26px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .detail {
    grid-column: 1;
    color: var(--quiet);
    font-size: 14px;
  }
  .choices {
    display: flex;
    grid-column: 2;
    flex-wrap: wrap;
    gap: 8px;
    margin: 6px 0;
  }
  .choices button {
    height: 38px;
    padding: 0 10px;
    color: var(--focus);
  }
  .choices button[aria-pressed="true"] {
    box-shadow: inset 0 0 0 2px var(--focus);
  }
  .value {
    margin-left: 9px;
    font-family: var(--font-number);
    font-size: 14px;
  }
  @media (width < 720px) {
    .row {
      grid-template-columns: minmax(0, 1fr);
      gap: 4px 0;
      padding-right: var(--text-inset);
    }
    .choices {
      grid-column: 1;
    }
  }
</style>
