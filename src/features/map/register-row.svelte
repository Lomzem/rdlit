<script lang="ts">
  import { addressParts, type Sheet } from "#features/compile";
  import Bars from "./bars.svelte";
  import { markAddress, markText, matchingField } from "./find.ts";
  import type { MapState } from "./map.svelte.ts";
  import Marked from "./marked.svelte";
  import { otherFact, resetOf } from "./numbers.ts";
  import { shortName } from "./strip.ts";

  let { map, sheet, row }: { map: MapState; sheet: Sheet; row: number } = $props();

  const node = $derived(map.rows?.node(row) ?? 0);
  const height = $derived(map.rows?.bodyHeight(row) ?? 0);
  const fields = $derived(map.fieldsOf(node));
  const isBroken = $derived(map.host.broken.has(node));
  const isSelected = $derived(map.host.selected?.node === node);
  const isTarget = $derived(map.target === node);
  const address = $derived(addressParts(map.addressOf(node)));
  const markedAddress = $derived(map.searching ? markAddress(address, map.parsed) : undefined);
  const fullName = $derived(`${sheet.name(node)} ${sheet.dimensions(node)}`.trim());
  const displayName = $derived(sheet.settings({ node, field: -1 }).get("name"));
  const depth = $derived(map.searching ? 0 : sheet.depth(node));
  /** Address, gutter and gap before the bit strip. */
  const catalogMargin = $derived(map.frame.phone ? 124 : 204);
  const nameMargin = $derived(map.catalog ? catalogMargin : map.frame.nameMargin);
  const nameRoom = $derived(map.nameWidth - nameMargin - depth * map.frame.indent);
  const displayRoom = $derived(
    displayName && !(map.catalog && map.frame.phone)
      ? Math.min(nameRoom / 3, map.measureOthers(displayName) + 10)
      : 0,
  );
  const name = $derived(
    map.nameWidth <= 0 ? fullName : shortName(fullName, nameRoom - displayRoom, map.measureName),
  );
  /** What another compiler does with it. */
  const others = $derived.by(() => {
    const numbers = map.otherNumbersOf(node, { first: 0, last: sheet.count(node) - 1 });
    return [...numbers, ...sheet.notes(node)].map(otherFact);
  });
  const change = $derived(map.marks?.of(node));
  const changed = $derived(change ? map.marks?.under(node) : undefined);
  const title = $derived([change?.text, ...others].filter(Boolean).join("\n"));
  const label = $derived(
    [
      fullName,
      address.join(""),
      ...(displayName ? [displayName] : []),
      fields.map((field) => `${field.name} [${field.bits}]`).join(", "),
      ...(change ? [change.severity === "ordinary" ? "changed" : change.severity] : []),
      ...(change ? [change.text] : []),
      ...others,
    ].join(", "),
  );
  const hit = $derived.by(() => {
    if (!map.searching) return undefined;
    const names = fields.map((field) => field.name);
    return fields[matchingField(sheet.name(node), names, map.parsed)];
  });
  const activeField = $derived(isSelected ? (map.host.selected?.field ?? -1) : -1);
  const isChosen = $derived(map.host.arranging.chosen.includes(node));

  /** The page moves with a selection, so a press of the mouse waits for the click. */
  function focus() {
    if (!isSelected && !map.isPressed) map.host.select({ node, field: -1 }, false);
  }

  function click(event: MouseEvent) {
    if (map.takeClick(node, event)) return;
    const bits = event.target instanceof Element ? event.target.closest("[data-field]") : null;
    const field = Number(bits?.getAttribute("data-field") ?? -1);
    if (map.host.source === "below" || isBroken) map.host.select({ node, field }, false);
    else if (field >= 0) void map.open(node, field);
    else void map.open(node);
  }
</script>

<button
  class={[
    "row target",
    {
      compact: map.catalog,
      selected: isSelected && map.host.source !== "closed",
      marked: isTarget,
      chosen: isChosen,
    },
  ]}
  aria-current={isTarget || undefined}
  id="register-{node}"
  style:--height="{height}px"
  aria-expanded="false"
  aria-label={label}
  draggable={map.canArrange && !isBroken}
  onclick={click}
  onfocus={focus}
>
  <span class="identity" style:--depth={depth}>
    {#if isBroken}
      <span class="sign">!</span>
    {:else}
      <span class="signs" title={title || undefined}>
        {#if change}<span class={["change", change.severity]}>{change.sign}</span>{/if}
        {others.length > 0 ? "≠" : ""}
      </span>
    {/if}
    <span class="names" title={[fullName, displayName].filter(Boolean).join(" · ")}>
      <span class="name">
        {#if map.searching && name === fullName}
          <Marked parts={markText(name, map.parsed)} />
        {:else}
          {name}
        {/if}
      </span>
      {#if displayName}<span class="display">{displayName}</span>{/if}
    </span>
    <span class="address">
      {#if markedAddress}
        {#if map.catalog}<Marked parts={markedAddress[0]} />{/if}<Marked parts={markedAddress[1]} />
      {:else}
        {map.catalog ? address.join("") : address[1]}
      {/if}
    </span>
    {#if hit}
      <span class="preview">
        <Marked parts={markText(hit.name, map.parsed)} />
        [{hit.bits}] · {hit.software} · {resetOf(hit)}
      </span>
    {/if}
  </span>
  <Bars {map} {sheet} {node} {fields} {changed} active={activeField} broken={isBroken} />
</button>

<style>
  .row {
    display: grid;
    grid-template-columns: var(--name) minmax(0, 1fr);
    align-items: center;
    width: 100%;
    min-height: var(--height);
  }
  .compact {
    grid-template-columns: var(--name) minmax(0, 1fr) 36px;
    box-shadow: inset 0 -1px var(--line-subtle);
  }
  .compact::after {
    content: "";
    justify-self: end;
    margin-right: 12px;
    width: 7px;
    height: 7px;
    border: solid var(--quiet);
    border-width: 1.5px 1.5px 0 0;
    transform: rotate(45deg);
  }
  .compact .identity {
    grid-template-columns: calc(var(--gutter) + var(--depth) * 19px) 150px minmax(0, 1fr);
  }
  .compact .address {
    grid-area: 1 / 2;
    text-align: left;
    font-size: 14px;
  }
  .compact .preview {
    grid-column: 3;
  }
  .compact .names {
    gap: 14px;
  }
  .compact .display {
    font-size: 14px;
  }
  .selected,
  .marked,
  .chosen,
  .target.row:focus-visible,
  .target.row:hover {
    background: var(--hover);
  }
  .chosen {
    box-shadow: -8px 0 var(--hover);
  }
  .target:focus-visible {
    outline: none;
  }
  .target:focus-visible :global(.strip::after) {
    position: absolute;
    inset: -4px 0;
    box-shadow:
      inset 0 -1px var(--focus),
      inset 0 1px var(--focus);
    content: "";
    pointer-events: none;
  }
  .identity {
    display: grid;
    grid-template-columns: calc(var(--gutter) + var(--depth) * 19px) minmax(0, 1fr) var(--offset);
    row-gap: 5px;
    align-items: center;
    padding-right: var(--name-gap);
  }
  .names {
    display: flex;
    align-items: baseline;
    gap: 10px;
    min-width: 0;
    padding-right: 6px;
  }
  .display {
    overflow: hidden;
    color: var(--quiet);
    font-size: 13px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .name {
    flex: none;
    max-width: 100%;
    overflow: hidden;
    font: 500 var(--name-size) var(--font-source);
    white-space: nowrap;
  }
  .selected .name,
  .chosen .name,
  .target:focus-visible .name {
    color: var(--focus);
  }
  .selected .name,
  .marked .name,
  .chosen .name,
  .target:focus-visible .name {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .address {
    color: var(--quiet);
    font: 13px var(--font-number);
    text-align: right;
  }
  .preview {
    grid-column: 2 / -1;
    overflow: hidden;
    color: var(--quiet);
    font-size: 13px;
    line-height: 18px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sign {
    color: var(--bad);
    font-size: 18px;
    font-weight: 600;
  }
  .signs {
    display: flex;
    gap: 1px;
    align-items: baseline;
    color: var(--quiet);
    font-size: 15px;
  }
  .change {
    color: var(--change);
    font-size: 12px;
  }
  .breaking,
  .unknown {
    color: var(--bad);
    font-size: 14px;
  }
  .target.row:not(:focus, .selected) :global(.changed) {
    display: none;
  }
  @media (width < 720px) {
    .row {
      grid-template-columns: minmax(0, 1fr);
      gap: 5px;
      align-content: center;
    }
    .identity {
      grid-template-columns: calc(var(--gutter) + var(--depth) * 12px) minmax(0, 1fr) 44px;
    }
    .compact {
      grid-template-columns: minmax(0, 1fr);
      gap: 2px;
    }
    .compact::after {
      display: none;
    }
    .compact .identity {
      grid-template-columns: calc(var(--gutter) + var(--depth) * 12px) minmax(0, 1fr) auto;
    }
    .compact .address {
      grid-area: 1 / 3;
      font-size: 12px;
    }
    .compact .preview {
      grid-column: 2 / -1;
    }
    .compact .display {
      display: none;
    }
    :global(.below) .address {
      padding-right: 7px;
    }
  }
</style>
