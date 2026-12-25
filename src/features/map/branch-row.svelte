<script lang="ts">
  import { onDestroy, tick } from "svelte";
  import { addressParts, type Sheet } from "#features/compile";
  import type { Container, MapState } from "./map.svelte.ts";
  import { elementOf, hex, otherFact } from "./numbers.ts";

  let { map, sheet, row }: { map: MapState; sheet: Sheet; row: number } = $props();

  const node = $derived(map.rows?.node(row) ?? 0);
  const elements = $derived(map.rows?.elements(row) ?? { first: 0, last: 0, open: false });
  const count = $derived(sheet.count(node));
  const isFirst = $derived(elements.first === 0);
  const name = $derived.by(() => {
    if (count === 1) return sheet.name(node);
    const { first, last } = elements;
    const sizes = sheet.dimensions(node);
    if (first === last) return `${sheet.name(node)} ${elementOf(sizes, first)}`;
    const [from, to] = [elementOf(sizes, first), elementOf(sizes, last)];
    const isFlat = sizes.lastIndexOf("[") === 0;
    return `${sheet.name(node)} ${isFlat ? `[${first}…${last}]` : `${from}…${to}`}`;
  });
  const depth = $derived(sheet.depth(node));
  const start = $derived(map.addressOf(node) + sheet.stride(node) * BigInt(elements.first));
  const end = $derived(
    start + sheet.stride(node) * BigInt(elements.last - elements.first + 1) - 1n,
  );
  const address = $derived.by(() => {
    const parts = addressParts(start);
    return depth === 0 ? parts.join("") : parts[1];
  });
  const other = $derived(map.otherAddressOf(node, elements.first));
  /** One register file has nothing to choose from, so it is only a heading. */
  const isStatic = $derived(count === 1);
  const sign = $derived.by(() => {
    if (isStatic) return "";
    return elements.open ? "⌄" : "›";
  });

  /** It follows the row, whose elements change while it has the focus. */
  const container: Container = {
    get row() {
      return row;
    },
    get name() {
      return name;
    },
    get from() {
      return start;
    },
    get to() {
      return end;
    },
  };

  function leave() {
    if (map.focused === container) map.focused = undefined;
  }

  onDestroy(leave);

  /** The strip of bytes covers rows, so a press of the mouse waits for the click. */
  function focus({ currentTarget }: FocusEvent & { currentTarget: HTMLElement }) {
    if (currentTarget.matches(":focus-visible")) map.focused = container;
  }

  /** A closed run opens at the element next to the open one, so its rows stay in place. */
  async function toggle({ currentTarget }: MouseEvent & { currentTarget: HTMLElement }) {
    const open = map.openElement(node);
    map.toggleElement(node, elements.last < open ? elements.last : elements.first);
    await tick();
    // The browser takes the focus from an element that moves in the page.
    currentTarget.focus({ preventScroll: true });
    map.focused = container;
  }
</script>

{#snippet content()}
  <span class="title">
    <i aria-hidden="true">{sign}</i>
    <span class="name">{name}</span>
    <span class="address">
      {#if other !== undefined}
        <span class="other" title={otherFact(addressParts(other).join(""))}>≠</span>
      {/if}
      {address}
    </span>
  </span>
  <span class="facts">
    {#if isFirst && !isStatic}
      <span>{sheet.kind(node)}</span>
      <span>× {count.toLocaleString("en-US")}</span>
      <span class="stride">+= {hex(sheet.stride(node))}</span>
    {/if}
  </span>
{/snippet}

{#if isStatic}
  <div class="branch" style:--depth={depth}>{@render content()}</div>
{:else}
  <button
    class="branch"
    id="branch-{node}-{elements.first}"
    style:--depth={depth}
    aria-expanded={elements.open}
    onclick={toggle}
    onfocus={focus}
    onblur={leave}
  >
    {@render content()}
  </button>
{/if}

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
    font-size: 17px;
    font-style: normal;
    font-weight: 600;
  }
  .name {
    overflow: hidden;
    font-size: 17px;
    font-weight: 600;
    line-height: 22px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  button:is(:hover, :focus-visible) .name {
    color: var(--focus);
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .address {
    color: var(--quiet);
    font: 13px var(--font-number);
  }
  .other {
    margin-right: 6px;
    font: 15px var(--font-label);
  }
  .facts {
    display: flex;
    gap: 14px;
    color: var(--quiet);
    font-size: 14px;
  }
  .stride {
    margin-left: 14px;
  }
  @media (width < 720px) {
    .branch {
      grid-template-columns: minmax(0, 1fr);
      gap: 7px;
      align-content: center;
      height: 64px;
    }
    .facts:empty {
      display: none;
    }
    .facts {
      padding-left: calc(23px + var(--depth) * 23px);
    }
  }
</style>
