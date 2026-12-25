<script lang="ts">
  import { tick } from "svelte";
  import { addressParts, type Sheet } from "#features/compile";
  import Bars from "./bars.svelte";
  import type { MapState } from "./map.svelte.ts";
  import Print from "./print.svelte";

  let { map, sheet }: { map: MapState; sheet: Sheet } = $props();

  /** More of them say nothing that the number in the heading does not say. */
  const MOST_CHOSEN = 50;
  const ROWS_AROUND = 8;

  let view = $state<HTMLElement>();
  let height = $state(0);
  let scrollTop = $state(0);
  let listTop = $state(0);

  const { arranging } = $derived(map.host);
  const { chosen, destination, destinations, newFolder } = $derived(arranging);
  /** A new folder has the row above the ones that are there. */
  const above = $derived(newFolder === undefined ? 0 : 1);
  const count = $derived(destinations.length + above);
  const rowHeight = $derived(map.frame.phone ? 64 : 62);
  const first = $derived(Math.max(0, Math.floor((scrollTop - listTop) / rowHeight) - ROWS_AROUND));
  const shown = $derived(
    destinations.slice(first, first + Math.ceil(height / rowHeight) + 2 * ROWS_AROUND),
  );

  function rangeText(from: bigint, to: bigint) {
    const [[prefix, start], [other, end]] = [addressParts(from), addressParts(to)];
    return `${prefix}${start}–${prefix === other ? "" : other}${end}`;
  }

  function freeText(from: bigint, to: bigint | undefined) {
    const [, start] = addressParts(from);
    return `Free ${start}${to === undefined ? "…" : `–${addressParts(to)[1]}`}`;
  }

  /** Only the rows near the view are there, so a far one needs the scroll first. */
  async function reveal(row: number) {
    const isFar = row >= above && (row - above < first || row - above >= first + shown.length);
    if (view && isFar) {
      view.scrollTop = listTop + row * rowHeight;
      ({ scrollTop } = view);
    }
    await tick();
    const button = view?.querySelector<HTMLElement>(`[data-destination="${row}"]`);
    button?.scrollIntoView({ block: "nearest" });
    return button;
  }

  async function step(event: KeyboardEvent) {
    const focused = document.activeElement?.getAttribute("data-destination") ?? undefined;
    // From the search, the arrows start at the mark.
    const marked = destination === undefined || destination === newFolder ? -1 : above;
    const at = focused === undefined ? marked : Number(focused);
    const places: Readonly<Record<string, number>> = {
      ArrowDown: at + 1,
      ArrowUp: at - 1,
      Home: 0,
      End: count - 1,
    };
    const next = places[event.key];
    const isArrow = event.key.startsWith("Arrow");
    if (next === undefined || !view || (focused === undefined && !isArrow)) return;
    event.preventDefault();
    event.stopPropagation();
    if (next < 0 || next >= count) return;
    (await reveal(next))?.focus({ preventScroll: true });
  }

  async function showMark() {
    await tick();
    if (destination !== undefined) await reveal(destination === newFolder ? 0 : above);
  }
</script>

<svelte:window onkeydown={step} oninput={showMark} />

<div
  class="picker"
  bind:this={view}
  bind:clientHeight={height}
  onscroll={() => (scrollTop = view?.scrollTop ?? 0)}
>
  <div class="chosen" bind:offsetHeight={listTop}>
    {#each chosen.slice(0, MOST_CHOSEN) as node (node)}
      <div class="register">
        <span class="name">{sheet.name(node)} {sheet.dimensions(node)}</span>
        <span class="offset">{addressParts(map.addressOf(node))[1]}</span>
        <div><Bars {map} {sheet} {node} fields={sheet.fields(node)} /></div>
      </div>
    {/each}
    {#if chosen.length > MOST_CHOSEN}<div class="rest">…</div>{/if}
  </div>
  {#if count === 0}<div class="nothing">∅</div>{/if}
  <div class="list" style:--height="{count * rowHeight}px">
    {#if newFolder !== undefined}
      <button
        class={["destination", { marked: destination === newFolder }]}
        aria-label="New folder {newFolder}"
        aria-current={destination === newFolder}
        data-destination={0}
        style:--top="0px"
        onclick={() => arranging.moveTo(newFolder)}
      >
        <span class="path">+ {newFolder}</span>
      </button>
    {/if}
    {#each shown as { path, from, to, free, sample }, index (path)}
      {const row = $derived(above + first + index)}
      <button
        class={["destination", { marked: destination === path }]}
        aria-current={destination === path}
        data-destination={row}
        style:--top="{row * rowHeight}px"
        onclick={() => arranging.moveTo(path)}
      >
        <span class="path">{path}</span>
        <span class="range">{rangeText(from, to)}</span>
        <span class="free">{freeText(free.from, free.to)}</span>
        <Print {sheet} nodes={sample} />
      </button>
    {/each}
  </div>
</div>

<style>
  .picker {
    position: absolute;
    inset: var(--ruler) var(--list-end, var(--edge)) var(--strip) calc(var(--inset) - var(--margin));
    z-index: 3;
    overflow: hidden auto;
    padding-left: var(--margin);
    background: var(--bg);
    scrollbar-width: none;
  }
  .chosen {
    padding: 4px 0 17px;
  }
  .register {
    display: grid;
    grid-template-columns: calc(var(--name) - var(--offset, 62px)) var(--offset, 62px) minmax(
        0,
        1fr
      );
    align-items: center;
    min-height: 42px;
  }
  .name {
    overflow: hidden;
    padding-left: var(--gutter);
    font-size: var(--name-size);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .offset {
    padding-right: var(--name-gap);
    color: var(--quiet);
    font: 13px var(--font-number);
    text-align: right;
  }
  .rest {
    padding-left: var(--gutter);
    color: var(--quiet);
  }
  .nothing {
    display: grid;
    height: 45vh;
    place-items: center;
    font-size: 24px;
    font-weight: 600;
  }
  .list {
    position: relative;
    height: var(--height);
  }
  .destination {
    display: grid;
    position: absolute;
    top: var(--top);
    grid-template-columns: var(--name) minmax(0, 1fr);
    grid-template-rows: 1fr 1fr;
    align-items: start;
    width: 100%;
    height: 62px;
    text-align: left;
  }
  .destination:is(:hover, :focus-visible),
  .picker:not(:focus-within) .marked {
    background: var(--hover);
    outline: none;
  }
  .destination:is(:hover, :focus-visible) .path,
  .picker:not(:focus-within) .marked .path {
    color: var(--focus);
  }
  .path,
  .range,
  .free {
    grid-column: 1;
    overflow: hidden;
    padding-left: 22px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .path {
    align-self: end;
    margin-bottom: 1px;
    font-size: 17px;
    font-weight: 500;
    line-height: 22px;
  }
  .range,
  .free {
    grid-row: 2;
    margin-top: -1px;
    color: var(--quiet);
    font-size: 14px;
    line-height: 18px;
  }
  .free,
  .destination:is(:hover, :focus-visible) .range {
    visibility: hidden;
  }
  .destination:is(:hover, :focus-visible) .free {
    visibility: visible;
  }
  .destination > :global(.print) {
    grid-row: 1 / 3;
    grid-column: 2;
    align-self: center;
  }
  @media (width < 720px) {
    .register {
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 5px 0;
      align-content: center;
      min-height: 66px;
    }
    .register > div {
      grid-column: 1 / -1;
    }
    .offset {
      padding-right: 0;
    }
    .destination {
      grid-template-columns: 46% 54%;
      height: 64px;
    }
    .path,
    .range,
    .free {
      padding-left: 0;
      font-size: 13px;
    }
    .path {
      line-height: 17px;
    }
    .range {
      font-size: 12px;
      line-height: 16px;
      white-space: normal;
    }
  }
</style>
