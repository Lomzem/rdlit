<script lang="ts">
  import { untrack } from "svelte";
  import { addressParts, sharedText, type Sheet } from "#features/compile";
  import type { MapState } from "./map.svelte.ts";
  import { hexOf } from "#lib/hex.ts";
  import { maskOf, otherFact, resetOf, resetWord } from "./numbers.ts";
  import { borderHeightOf, observeBox } from "./observe.ts";

  let { map, sheet, node }: { map: MapState; sheet: Sheet; node: number } = $props();

  let list = $state<HTMLElement>();
  let listHeight = $state(0);
  let content = $state(0);
  let scrolled = $state(0);
  let lastScrollKey = "";

  const fields = $derived(map.fieldsOf(node));
  const isOpen = $derived(map.openNode === node);
  const { register } = $derived(map.host.editing);
  const name = $derived(register?.node === node ? register.name : sheet.name(node));
  const { notation } = $derived(map.host.editing);
  const change = $derived(map.marks?.of(node));
  const isShortened = $derived(map.openName(node) !== name);
  const selected = $derived(map.host.selected?.field ?? -1);
  const field = $derived(fields[selected]);
  const encode = $derived(
    selected < 0 ? undefined : sheet.settings({ node, field: selected }).get("encode"),
  );
  const members = $derived(selected < 0 ? [] : sheet.members(node, selected));
  const width = $derived(sheet.width(node));
  const others = $derived.by(() => {
    const numbers = map.otherNumbersOf(node, { first: 0, last: sheet.count(node) - 1 });
    return [...numbers, ...sheet.notes(node)];
  });
  const hints = $derived(isOpen ? sheet.hintsOf(node) : []);
  /** How many bits have a field if none is free, or what else the value with the focus changes. */
  const effect = $derived(
    map.showsCapacity ? `${width} / ${width} bits` : (sharedText(map.shared) ?? ""),
  );
  const line = $derived(map.frame.phone ? 24 : 22);
  const page = $derived(Math.max(line, Math.floor(listHeight / line) * line));
  const hasMore = $derived(content > listHeight + 1);
  const isLast = $derived(scrolled + listHeight >= content - 1);

  const syncScroll = () => {
    if (!list) return;
    const limit = Math.max(0, content - listHeight);
    if (scrolled > limit) scrolled = list.scrollTop;
  };
  const observeList = observeBox((entry) => {
    listHeight = entry.contentRect.height;
    syncScroll();
  });
  const observeContent = observeBox((entry) => {
    content = borderHeightOf(entry);
    syncScroll();
  });

  function resetScroll(element: HTMLElement) {
    const key = `${node}:${isOpen}`;
    if (lastScrollKey === key) return;
    lastScrollKey = key;
    untrack(() => {
      if (scrolled !== 0) {
        element.scrollTop = 0;
        scrolled = 0;
      }
    });
  }

  function turn() {
    if (!list) return;
    list.scrollTop = isLast ? 0 : list.scrollTop + page;
    scrolled = list.scrollTop;
  }
</script>

<div
  class={["strip", { open: isOpen, wide: isOpen && width > 64 }]}
  aria-live="polite"
  aria-atomic="true"
>
  {#if isOpen}
    <div class="caption">
      <span>Reset word <span class="number">{resetWord(fields, width)}</span></span>
      {#if field}
        <span>Mask <span class="number">{maskOf(field, width)}</span></span>
      {/if}
      {#if sheet.dimensions(node) || effect}
        <span class="array">
          {#if sheet.dimensions(node)}
            {sheet.dimensions(node)} <span class="number">+= {hexOf(sheet.stride(node))}</span>
          {/if}
          <span class="effect">{effect}</span>
        </span>
      {/if}
    </div>
  {:else}
    <div class="caption">
      <b>{name}</b>
      <span class="number">{addressParts(map.addressOf(node)).join("")}</span>
      {#if change}
        <span class={["change", change.severity]}>{change.sign} {change.text}</span>
      {/if}
    </div>
  {/if}
  <div
    class={["list", { paged: hasMore }]}
    style:--line-height="{line}px"
    bind:this={list}
    {@attach observeList}
    {@attach resetScroll}
    onscroll={() => (scrolled = list?.scrollTop ?? 0)}
  >
    <div class="items" {@attach observeContent}>
      {#if isOpen}
        {#if isShortened}<span class="item whole">{name}</span>{/if}
        {#if notation && !notation.isInside}<span class="item">{notation.text}</span>{/if}
        {#if field?.resetSource && map.host.editing.word === undefined}
          <span class="item whole">{resetOf(field)}</span>
        {/if}
        {#each map.otherValues as { value, name: use }, index (index)}
          <span class="item"><span class="number">{value}</span>{use}</span>
        {/each}
        {#each others as fact, index (index)}
          <span class="item">{otherFact(fact)}</span>
        {/each}
        {#each hints as fact, index (index)}<span class="item">{fact}</span>{/each}
        {#if encode}<span class="item whole">{encode}</span>{/if}
        {#each members as { name, value }, index (index)}
          <span class="item"><span class="number">{hexOf(value)}</span>{name}</span>
        {/each}
      {:else}
        {#each fields as shown, index (index)}
          <button class="item" onclick={() => map.open(node, index)}>
            <span class="number">[{shown.bits}]</span>
            {shown.name}
          </button>
        {/each}
      {/if}
    </div>
  </div>
  {#if hasMore}
    <button class="more" aria-label={isOpen ? "More details" : "More fields"} onclick={turn}>
      {isLast ? "↑" : "↓"}
    </button>
  {/if}
</div>

<style>
  .strip {
    --pager-size: 28px;
    display: grid;
    grid-template-columns: var(--name) minmax(0, 1fr);
    height: 100%;
    padding: 11px 0 6px;
  }
  .strip.open {
    position: relative;
    height: auto;
    grid-template-columns: minmax(0, 1fr);
    gap: 4px;
    padding-block: 10px;
  }
  .open .caption {
    flex-direction: row;
    flex-wrap: wrap;
    gap: 2px 28px;
    padding: 0;
  }
  .open .caption > span {
    height: auto;
    line-height: 23px;
    max-width: 100%;
  }
  .open .caption .number {
    color: var(--fg);
  }
  .open .list {
    max-height: calc(2 * var(--line-height));
  }
  .open .list:has(.items:empty) {
    display: none;
  }
  .wide .caption > span {
    display: flex;
    white-space: nowrap;
  }
  .wide .caption .number {
    overflow-x: auto;
    scrollbar-width: none;
  }
  .caption {
    display: flex;
    flex-direction: column;
    gap: 5px;
    min-width: 0;
    padding-right: 18px;
    color: var(--quiet);
    font: 13px / 23px var(--font-number);
  }
  .caption > span {
    height: 23px;
    line-height: 29px;
  }
  .caption > span > .number {
    margin-left: 10px;
  }
  .caption b {
    overflow-wrap: anywhere;
    color: var(--fg);
    font: 500 15px / 21px var(--font-label);
  }
  .caption:has(.array) {
    gap: 0;
  }
  .caption:has(.change) {
    gap: 3px;
  }
  .caption:has(.change) > span {
    height: 15px;
    line-height: 15px;
    white-space: nowrap;
  }
  .effect {
    color: var(--fg);
  }
  .change {
    font-family: var(--font-label);
  }
  .breaking,
  .unknown {
    color: var(--bad);
  }
  .number {
    color: var(--quiet);
    font-family: var(--font-number);
  }
  .items {
    display: flex;
    flex-wrap: wrap;
    align-content: start;
    column-gap: 20px;
  }
  .list {
    overflow: auto;
    scroll-snap-type: y mandatory;
    scrollbar-width: none;
  }
  .paged {
    margin-right: calc(var(--pager-size) + 6px);
  }
  span.item .number {
    margin-right: 13px;
    color: var(--fg);
  }
  .item {
    height: var(--line-height);
    scroll-snap-align: start;
    font-size: 13px;
    line-height: var(--line-height);
    white-space: nowrap;
  }
  .item.whole {
    height: auto;
    overflow-wrap: anywhere;
    white-space: normal;
  }
  .more {
    position: absolute;
    top: 12px;
    right: 0;
    width: var(--pager-size);
    height: var(--pager-size);
    color: var(--focus);
    text-align: center;
  }
  @media (width <= 1100px) {
    .items {
      column-gap: 12px;
    }
  }
  @media (height <= 600px) {
    .strip {
      padding-block: 5px;
    }
    .caption {
      gap: 0;
    }
    .caption:has(.array) > span {
      height: 21px;
      line-height: 21px;
    }
  }
  @media (width < 720px) {
    .caption > .change {
      display: none;
    }
    .caption:has(.change) > span {
      height: 23px;
      line-height: 29px;
    }
    .strip {
      --pager-size: 44px;
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: 26px minmax(0, 1fr);
      padding: 4px 0;
    }
    .caption {
      flex-direction: row;
      gap: 10px;
      justify-content: space-between;
      padding: 0;
    }
    .caption b {
      font-size: 14px;
    }
    .items {
      column-gap: 10px;
    }
    .item {
      font-size: 12px;
    }
    .more {
      top: 32px;
    }
    .strip.open {
      position: relative;
      grid-template-rows: auto auto;
      row-gap: 4px;
    }
    .open .caption {
      align-content: center;
      gap: 0 12px;
    }
    .open .caption > span {
      max-width: 100%;
      display: flex;
      flex: 1 1 auto;
      flex-wrap: wrap;
      justify-content: space-between;
      column-gap: 6px;
      height: auto;
      line-height: 21px;
    }
    .open .caption > span > .number {
      margin-left: 0;
      white-space: nowrap;
    }
    .open .paged {
      grid-column: span 2;
      margin-right: 0;
    }
    .open .more {
      position: static;
      grid-area: 1 / 2;
      align-self: center;
    }
  }
</style>
