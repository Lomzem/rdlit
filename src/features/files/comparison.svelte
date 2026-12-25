<script lang="ts">
  import { returnFocus } from "#lib/ui/return-focus.ts";
  import VirtualList from "#lib/ui/virtual-list.svelte";
  import { ThumbnailBars, type MapState, type Thumbnail } from "#features/map";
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

  const HEADER = 46;
  const EDGE = 8;
  /** The room for two differences. */
  const LEAST = 280;
  const number = new Intl.NumberFormat("en-US");

  let bodyHeight = $state(0);

  const count = $derived(comparison.hunks?.length ?? 0);

  /** Leaves a few rows of the map above it if there is room, and covers only whole ones below. */
  const place = $derived.by(() => {
    const limit = map.viewHeight - EDGE;
    const wanted = HEADER + bodyHeight + 2;
    const ends = map.rowEnds.filter((end) => end > 0 && end <= limit);
    const least = Math.min(wanted, LEAST);
    const above = map.frame.phone ? 2 : 3;
    const top =
      ends.slice(0, map.height <= 600 ? 1 : above).findLast((end) => limit - end >= least) ?? 0;
    const bottom = Math.min(limit, top + wanted);
    return { top, height: (ends.find((end) => end >= bottom) ?? map.viewHeight) - top };
  });

  /** The register and what differs in it, or the line of a text that belongs to none. */
  function describe({ from, property = "", isEndings }: Hunk) {
    if (isEndings) return { title: property, detail: "", bars: [] };
    const { line, register, field, bars } = ownerAt(from);
    if (register === undefined) return { title: `Line ${line}`, detail: property, bars };
    const what = property || `Line ${line}`;
    return { title: register, detail: field ? `${field} ${what}` : what, bars };
  }

  function focusPanel(panel: HTMLElement) {
    panel.focus();
  }

  /** The user can be at a button of the header by then. */
  function focusFirst(body: HTMLElement) {
    if (document.activeElement !== body.closest("section")) return;
    body.querySelector<HTMLElement>(".choices button")?.focus({ preventScroll: true });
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

<section
  aria-label="Compare {name}"
  aria-busy={comparison.hunks === undefined}
  tabindex="-1"
  style:--panel-top="{place.top}px"
  style:--panel-height="{place.height}px"
  {@attach returnFocus}
  {@attach focusPanel}
>
  <header>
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
    <button class="apply" disabled={!comparison.hunks} onclick={onapply}>Apply</button>
    <button class="close" aria-label="Close" onclick={onclose}>×</button>
  </header>
  {#if comparison.hunks}
    <div class="body" {@attach focusFirst}>
      <VirtualList
        items={comparison.hunks}
        keyOf={(hunk) => hunk}
        estimate={map.frame.phone ? 158 : 94}
        {row}
        label="Differences"
        bind:height={bodyHeight}
      />
    </div>
  {/if}
</section>

<style>
  section {
    --text-inset: 12px;
    display: grid;
    position: absolute;
    top: calc(var(--ruler) + var(--panel-top));
    right: var(--edge);
    left: var(--inset);
    z-index: 10;
    grid-template-rows: 46px minmax(0, 1fr);
    grid-template-columns: minmax(0, 1fr);
    height: var(--panel-height);
    border: 1px solid var(--line);
    background: var(--pad);
  }
  header {
    display: flex;
    gap: 15px;
    align-items: baseline;
    padding-left: var(--text-inset);
    background: var(--hover);
    line-height: 46px;
  }
  h2 {
    overflow: hidden;
    font-weight: 500;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .apply {
    margin-left: auto;
    padding: 0 14px;
    color: var(--focus);
  }
  .close {
    width: 44px;
    color: var(--focus);
    font-size: 20px;
    text-align: center;
  }
  section:focus {
    outline: none;
  }
  .count {
    overflow: hidden;
    color: var(--quiet);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .body {
    min-height: 0;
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
    section {
      --text-inset: 8px;
    }
    header {
      gap: 10px;
    }
    header > [aria-hidden] {
      display: none;
    }
    .apply {
      padding: 0 6px;
    }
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
