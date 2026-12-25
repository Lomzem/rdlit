<script lang="ts">
  import { returnFocus } from "#lib/ui/return-focus.ts";
  import { ThumbnailBars, type MapState, type Thumbnail } from "#features/map";
  import type { Comparison } from "./comparison.svelte.ts";
  import { timeOf } from "./facts.ts";
  import { shortened, type Hunk } from "./hunks.ts";

  /** What a place in the text belongs to. */
  export interface Owner {
    readonly line: number;
    readonly name: string | undefined;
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

  let bodyHeight = $state(0);

  /** Covers whole rows of the map, and scrolls if there are more differences than room. */
  const place = $derived.by(() => {
    const limit = map.viewHeight - EDGE;
    const ends = map.rowEnds.filter((end) => end > 0 && end <= limit);
    const above = map.height <= 600 ? 1 : 3;
    const top = ends[(map.frame.phone ? Math.min(above, 2) : above) - 1] ?? 0;
    const bottom = top + HEADER + bodyHeight + 2;
    const end = ends.find((row) => row >= bottom) ?? (bottom <= limit ? bottom : ends.at(-1));
    return { top, height: Math.min(limit, end ?? limit) - top };
  });
  const entries = $derived(comparison.hunks.map((hunk) => ({ hunk, owner: ownerAt(hunk.from) })));

  function focusFirst(panel: HTMLElement) {
    panel.querySelector<HTMLElement>(".choices button")?.focus();
    return () => undefined;
  }
</script>

{#snippet choice(hunk: Hunk, isDisk: boolean)}
  {const text = $derived(isDisk ? hunk.theirs : hunk.mine)}
  <button
    aria-pressed={comparison.isTaken(hunk) === isDisk}
    title={text}
    onclick={() => comparison.take(hunk, isDisk)}
  >
    {isDisk ? "Disk" : "Current"} <span class="value">{shortened(text)}</span>
  </button>
{/snippet}

<section
  aria-label="Compare {name}"
  style:--panel-top="{place.top}px"
  style:--panel-height="{place.height}px"
  {@attach returnFocus}
  {@attach focusFirst}
>
  <header>
    <h2>{name}</h2>
    {#if comparison.time}
      <span aria-hidden="true">·</span>
      <time datetime={comparison.time.toISOString()}>{timeOf(comparison.time)}</time>
    {/if}
    <button class="apply" onclick={onapply}>Apply</button>
    <button class="close" aria-label="Close" onclick={onclose}>×</button>
  </header>
  <div class="scroll">
    <ul bind:clientHeight={bodyHeight}>
      {#each entries as { hunk, owner } (hunk)}
        {const label = $derived(owner.name ?? `Line ${owner.line}`)}
        {const property = $derived(hunk.property ?? (owner.name ? `Line ${owner.line}` : ""))}
        <li>
          <span class="name">{label}</span>
          <span class="property">{property}</span>
          {#if owner.bars.length > 0}
            <span class="bars"><ThumbnailBars bars={owner.bars} isLarge /></span>
          {/if}
          <div class="choices" role="group" aria-label="{label} {property}">
            {@render choice(hunk, false)}
            {@render choice(hunk, true)}
          </div>
        </li>
      {/each}
    </ul>
  </div>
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
  .scroll {
    overflow: auto;
    scrollbar-width: none;
  }
  ul {
    display: grid;
    gap: 14px;
    padding: 12px 0;
  }
  li {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto minmax(
        0,
        calc(100% - var(--name) + var(--text-inset) + 1px)
      );
    align-items: center;
    padding-left: var(--text-inset);
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .property {
    margin-right: calc(var(--name-gap) + 2px);
    color: var(--quiet);
    font-size: 14px;
    line-height: 26px;
  }
  .bars {
    grid-column: 3;
  }
  .choices {
    display: flex;
    grid-column: 3;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 10px;
  }
  .bars + .choices {
    grid-row: 2;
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
    li {
      grid-template-columns: minmax(0, 1fr) auto;
      padding-right: var(--text-inset);
    }
    .property {
      margin-right: 0;
    }
    .bars,
    .choices,
    .bars + .choices {
      grid-row: auto;
      grid-column: 1 / -1;
    }
  }
</style>
