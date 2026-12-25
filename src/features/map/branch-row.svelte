<script lang="ts">
  import { addressParts, type Sheet } from "#features/compile";
  import type { MapState } from "./map.svelte.ts";
  import { hex } from "./numbers.ts";

  let { map, sheet, row }: { map: MapState; sheet: Sheet; row: number } = $props();

  const node = $derived(map.rows?.node(row) ?? 0);
  const elements = $derived(map.rows?.elements(row) ?? { first: 0, last: 0, open: false });
  const count = $derived(sheet.count(node));
  const isFirst = $derived(elements.first === 0 || (count > 4 && elements.open));
  const name = $derived.by(() => {
    if (count === 1) return sheet.name(node);
    const { first, last } = elements;
    return `${sheet.name(node)} [${first === last ? first : `${first}…${last}`}]`;
  });
  const depth = $derived.by(() => {
    let levels = 0;
    for (let around = sheet.parent(node); around >= 0; around = sheet.parent(around)) {
      if (!sheet.isFlat(around)) levels += 1;
    }
    return levels;
  });
  const address = $derived.by(() => {
    const parts = addressParts(map.addressOf(node) + sheet.stride(node) * BigInt(elements.first));
    return depth === 0 ? parts.join("") : parts[1];
  });

  /** A closed run opens at the element next to the open one, so its rows stay in place. */
  function toggle() {
    const open = map.openElement(node);
    map.toggleElement(node, elements.last < open ? elements.last : elements.first);
  }
</script>

<button class="branch" style:--depth={depth} aria-expanded={elements.open} onclick={toggle}>
  <span class="title">
    <i aria-hidden="true">{elements.open ? "⌄" : "›"}</i>
    <span class="name">{name}</span>
    <span class="address">{address}</span>
  </span>
  <span class="facts">
    {#if isFirst}
      <span>{sheet.kind(node)}</span>
      {#if count > 1}
        <span>× {count.toLocaleString("en-US")}</span>
        <span>+= {hex(sheet.stride(node))}</span>
      {/if}
    {/if}
  </span>
</button>

<style>
  .branch {
    display: grid;
    grid-template-columns: var(--name) minmax(0, 1fr);
    align-items: center;
    width: 100%;
    height: 54px;
  }
  .title {
    display: grid;
    grid-template-columns: 23px minmax(0, 1fr) auto;
    align-items: baseline;
    padding: 0 var(--name-gap) 0 calc(var(--depth) * 23px);
  }
  i {
    font-style: normal;
  }
  .name {
    overflow: hidden;
    font-size: 17px;
    font-weight: 600;
    line-height: 22px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .branch:is(:hover, :focus-visible) .name {
    color: var(--focus);
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .address {
    color: var(--quiet);
    font: 13px var(--font-number);
  }
  .facts {
    display: flex;
    gap: 16px;
    color: var(--quiet);
    font-size: 14px;
  }
  @media (width < 720px) {
    .branch {
      grid-template-columns: minmax(0, 1fr);
      gap: 5px;
      align-content: center;
      height: 62px;
    }
    .facts {
      min-height: 17px;
      padding-left: calc(23px + var(--depth) * 23px);
    }
  }
</style>
