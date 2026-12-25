<script lang="ts">
  import { onDestroy } from "svelte";
  import { addressParts, type Sheet } from "#features/compile";
  import { SIGNS } from "./change-marks.ts";
  import type { Container, MapState } from "./map.svelte.ts";
  import { hexOf } from "#lib/hex.ts";
  import { elementOf, otherFact } from "./numbers.ts";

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
  const others = $derived.by(() => {
    const notes = elements.first === 0 ? sheet.notes(node) : [];
    return [...map.otherNumbersOf(node, elements), ...notes].map(otherFact);
  });
  const change = $derived.by(() => {
    if (elements.first !== 0) return undefined;
    const own = map.marks?.of(node);
    if (own || elements.open || count === 1) return own;
    // A closed container hides the marks of its registers.
    const isHidden = map.openElement(node) < 0;
    const severity = isHidden ? map.marks?.inside(node) : undefined;
    return severity && { sign: SIGNS[severity], severity, text: "" };
  });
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
    get others() {
      return others;
    },
  };

  function leave() {
    if (map.focused === container) map.focused = undefined;
  }

  onDestroy(leave);

  /** The strip of bytes covers rows, so a press of the mouse waits for the click. */
  function focus() {
    if (!map.isPressed) map.focused = container;
  }

  /** A closed run opens at the element next to the open one, so its rows stay in place. */
  async function toggle({ currentTarget }: MouseEvent & { currentTarget: HTMLElement }) {
    const { first, last } = elements;
    await map.chooseElement(node, last < map.openElement(node) ? last : first);
    // A press of the mouse gave it the focus already, so there was no event for it.
    if (document.activeElement === currentTarget) map.focused = container;
  }
</script>

{#snippet content()}
  <span class="title">
    <i aria-hidden="true">{sign}</i>
    <span class="name">{name}</span>
    <span class="address">
      {#if change}
        <span
          class={["change", change.severity]}
          role="img"
          aria-label={change.text || change.severity}
          title={change.text || undefined}
        >
          {change.sign}
        </span>
      {/if}
      {#if others.length > 0}
        {const fact = $derived(others.join(", "))}
        <span class="other" role="img" aria-label={fact} title={fact}>≠</span>
      {/if}
      {address}
    </span>
  </span>
  <span class="facts">
    {#if isFirst && !isStatic}
      <span>{sheet.kind(node)}</span>
      <span>× {count.toLocaleString("en-US")}</span>
      <span class="stride">+= {hexOf(sheet.stride(node))}</span>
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
  .change {
    margin-right: 6px;
    color: var(--change);
    font: 12px var(--font-label);
  }
  .breaking,
  .unknown {
    color: var(--bad);
    font-size: 14px;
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
