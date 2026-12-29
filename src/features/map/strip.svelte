<script lang="ts">
  import { addressParts, sharedText, type Sheet } from "#features/compile";
  import type { MapState } from "./map.svelte.ts";
  import { hexOf } from "#lib/hex.ts";
  import { maskOf, otherFact, resetOf, resetWord } from "./numbers.ts";

  let { map, sheet, node }: { map: MapState; sheet: Sheet; node: number } = $props();

  let list = $state<HTMLElement>();
  let listHeight = $state(0);
  let scrolled = $state(0);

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
  const content = $derived(listHeight && list ? list.scrollHeight : 0);
  const hasMore = $derived(content > listHeight + 1);
  const isLast = $derived(scrolled + page >= content - 1);

  function turn() {
    if (list) list.scrollTop = isLast ? 0 : list.scrollTop + page;
  }
</script>

<div
  class={["strip", { open: isOpen, wide: isOpen && width > 64 }]}
  aria-live="polite"
  aria-atomic="true"
>
  {#if isOpen}
    <div class={["caption", { cued: map.hiddenActions > 1 }]}>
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
  {#key node}
    <div
      class={["list", { paged: hasMore }]}
      bind:this={list}
      bind:clientHeight={listHeight}
      onscroll={() => (scrolled = list?.scrollTop ?? 0)}
    >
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
  {/key}
  {#if map.hiddenActions > 1}
    <button class="cue" aria-label="Show actions" onclick={() => map.showActions()}>↓</button>
  {/if}
  {#if hasMore}
    <button class="more" aria-label="More fields" onclick={turn}>{isLast ? "↑" : "↓"}</button>
  {/if}
</div>

<style>
  .strip {
    display: grid;
    grid-template-columns: var(--name) minmax(0, 1fr);
    height: 100%;
    padding: 11px 0 6px;
  }
  .wide .caption > span {
    display: flex;
    white-space: nowrap;
  }
  .wide .caption .number {
    overflow-x: auto;
    scrollbar-width: none;
  }
  @media (width >= 720px) {
    .strip.wide {
      grid-template-columns: max-content minmax(0, 1fr);
    }
    .wide .caption {
      min-width: var(--name);
      max-width: 50vw;
    }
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
  .list {
    display: flex;
    flex-wrap: wrap;
    align-content: start;
    column-gap: 20px;
    overflow: auto;
    scroll-snap-type: y mandatory;
    scrollbar-width: none;
  }
  .paged {
    padding-right: 34px;
  }
  span.item .number {
    margin-right: 13px;
    color: var(--fg);
  }
  .item {
    height: 22px;
    scroll-snap-align: start;
    font-size: 13px;
    line-height: 22px;
    white-space: nowrap;
  }
  .item.whole {
    height: auto;
    overflow-wrap: anywhere;
    white-space: normal;
  }
  .cue {
    position: absolute;
    top: 0;
    right: 0;
    width: 36px;
    height: 34px;
    color: var(--focus);
    font-size: 18px;
    text-align: center;
  }
  .more {
    position: absolute;
    top: 12px;
    right: 0;
    width: 28px;
    height: 28px;
    color: var(--focus);
    text-align: center;
  }
  @media (width <= 1100px) {
    .list {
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
    .cued {
      padding-right: 34px;
    }
    .effect {
      position: absolute;
      right: 0;
      bottom: 8px;
      background: var(--bg);
    }
    .caption b {
      font-size: 14px;
    }
    .list {
      column-gap: 10px;
    }
    .item {
      height: 24px;
      font-size: 12px;
      line-height: 24px;
    }
    .more {
      top: 32px;
    }
    .strip.open {
      position: relative;
      grid-template-rows: auto minmax(0, 1fr);
      row-gap: 4px;
    }
    .open .caption {
      flex-wrap: wrap;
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
    .open .more {
      grid-row: 2;
      top: 0;
    }
  }
</style>
