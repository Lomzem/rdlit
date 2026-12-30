<script lang="ts">
  import { addressParts, type Sheet } from "#features/compile";
  import { markAddress, markText } from "./find.ts";
  import type { MapState } from "./map.svelte.ts";
  import Marked from "./marked.svelte";
  import type { Rows } from "./rows.ts";

  interface Props {
    map: MapState;
    sheet: Sheet;
    rows: Rows;
    row: number;
  }

  let { map, sheet, rows, row }: Props = $props();

  const node = $derived(rows.node(row));
  const group = $derived(rows.group(row));
  const explicit = $derived(sheet.hasGroup(node));
  const title = $derived(sheet.folder(node));
  const address = $derived(addressParts(map.addressOf(node)).join(""));
  const amount = $derived((group?.end ?? 0) - node);
  const count = $derived(`${amount.toLocaleString("en-US")} register${amount === 1 ? "" : "s"}`);
  const { arranging } = $derived(map.host);
  const isTarget = $derived(
    arranging.prompt?.kind === "drag" &&
      !arranging.isBadTarget &&
      arranging.prompt.to === (sheet.group(node) ?? ""),
  );
  /** Only if the register above has another one. */
  const prefix = $derived.by(() => {
    const isAfterRegister = row > 0 && !rows.elements(row - 1);
    if (isAfterRegister && sheet.page(rows.node(row - 1)) === sheet.page(node)) return undefined;
    return markAddress(addressParts(map.addressOf(node)), map.parsed)[0];
  });
</script>

{#snippet content()}
  {#if explicit}
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M1.5 4a1 1 0 0 1 1-1H6l2 2h5.5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1Z" />
    </svg>
  {/if}
  <span class="path"><Marked parts={markText(title, map.parsed)} /></span>
  {#if !map.searching}<span class="amount">{amount.toLocaleString("en-US")}</span>{/if}
  {#if !map.searching}
    <span class="prefix" id="group-address-{node}">{address}</span>
  {:else if prefix}
    <span class="prefix"><Marked parts={prefix} /></span>
  {/if}
{/snippet}

<h2
  class={["folder", { target: isTarget, compact: map.catalog }]}
  draggable={map.canArrange}
  aria-label={title}
>
  {#if !map.searching && group}
    <button
      id="group-{node}"
      style:--indent="{sheet.depth(node) * map.frame.indent}px"
      aria-label="{title}, {count}"
      aria-expanded={!rows.isCollapsed(row)}
      aria-describedby={
        explicit ? "group-address-" + node : "ungrouped-" + node + " group-address-" + node
      }
      title="{title}, {count}"
      data-keeps-draft
      onclick={() => map.toggleGroup(group)}
      onfocus={() => (map.focusedGroup = node)}
      onblur={() => (map.focusedGroup = -1)}
    >
      <i aria-hidden="true"></i>
      {#if !explicit}<span hidden id="ungrouped-{node}">Ungrouped</span>{/if}
      {@render content()}
    </button>
  {:else}
    {@render content()}
  {/if}
</h2>

<style>
  .folder,
  button {
    display: flex;
    align-items: center;
    gap: 10px;
    width: 100%;
    height: 43px;
    font-size: 15px;
    font-weight: 600;
  }
  .folder {
    padding-top: 3px;
    padding-right: calc(100% - var(--name) + var(--name-gap));
    border-top: 1px solid var(--line-subtle);
  }
  .compact {
    padding-right: 0;
    border-top: 0;
    border-bottom: 1px solid var(--line);
    font-size: 16px;
  }
  .compact .prefix {
    position: absolute;
    clip-path: inset(50%);
  }
  button {
    height: 100%;
    padding-left: var(--indent);
  }
  button:is(:hover, :focus-visible) {
    color: var(--focus);
  }
  svg {
    flex: none;
    margin-right: -4px;
    fill: none;
    color: var(--quiet);
    stroke: currentColor;
    stroke-width: 1.35;
  }
  i {
    flex: none;
    width: 8px;
    height: 8px;
    margin: 0 3px 0 4px;
    border: solid currentColor;
    border-width: 0 2px 2px 0;
    transform: rotate(-45deg);
  }
  [aria-expanded="true"] i {
    transform: translateY(-2px) rotate(45deg);
  }
  .target {
    outline: 2px dashed var(--focus);
    outline-offset: -2px;
  }
  .path {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .prefix {
    margin-left: auto;
    white-space: nowrap;
  }
  .prefix,
  .amount {
    color: var(--quiet);
    font: 12px var(--font-number);
  }
  @media (width < 720px) {
    .folder {
      height: 36px;
    }
  }
</style>
