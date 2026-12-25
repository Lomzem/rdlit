<script lang="ts">
  import { addressParts, type Sheet } from "#features/compile";
  import { addressText, ValueBox } from "#features/edit";
  import Bars from "./bars.svelte";
  import { markAddress, markText, matchingField } from "./find.ts";
  import type { MapState } from "./map.svelte.ts";
  import Marked from "./marked.svelte";
  import OpenRegister from "./open-register.svelte";
  import { bitsOf, resetOf } from "./numbers.ts";
  import { balancedName, shortName } from "./strip.ts";

  let { map, sheet, row }: { map: MapState; sheet: Sheet; row: number } = $props();

  const node = $derived(map.rows?.node(row) ?? 0);
  const fields = $derived(map.fieldsOf(node));
  const isOpen = $derived(map.openNode === node);
  const { editing } = $derived(map.host);
  const register = $derived(isOpen ? editing.register : undefined);
  const isBroken = $derived(map.host.broken.has(node));
  const isSelected = $derived(map.host.selected?.node === node);
  const isTarget = $derived(map.target === node);
  const address = $derived(addressParts(map.addressOf(node)));
  const [, offset] = $derived(markAddress(address, map.parsed));
  const fullName = $derived(`${sheet.name(node)} ${sheet.dimensions(node)}`.trim());
  const name = $derived(
    shortName(fullName, map.nameWidth - map.frame.nameMargin - depthOf(node) * 19, map.measureName),
  );
  const openName = $derived(
    balancedName(
      register?.name ?? sheet.name(node),
      map.nameWidth - map.frame.openMargin,
      map.measureOpenName,
    ),
  );
  const label = $derived(
    [
      fullName,
      address.join(""),
      fields.map((field) => `${field.name} [${bitsOf(field)}]`).join(", "),
    ].join(", "),
  );
  const hit = $derived.by(() => {
    if (!map.searching) return undefined;
    const names = fields.map((field) => field.name);
    return fields[matchingField(names, map.parsed)];
  });
  const activeField = $derived(isSelected ? (map.host.selected?.field ?? -1) : -1);

  function depthOf(start: number) {
    if (map.searching) return 0;
    let depth = 0;
    for (let around = sheet.parent(start); around >= 0; around = sheet.parent(around)) {
      if (!sheet.isFlat(around)) depth += 1;
    }
    return depth;
  }

  function click(event: MouseEvent) {
    const bits = event.target instanceof Element ? event.target.closest("[data-field]") : null;
    const field = Number(bits?.getAttribute("data-field") ?? -1);
    if (map.host.source === "below" || isBroken) map.host.select({ node, field }, false);
    else if (field >= 0) void map.open(node, field);
    else if (event.detail === 0) void map.toggle(node);
    else if (!isOpen) void map.open(node);
  }
</script>

{#if isOpen}
  <div class={["row open", { broken: isBroken }]}>
    <div class="heading">
      <button class="fold" aria-label="Collapse register" onclick={() => map.close()}>
        {isBroken ? "!" : "⌄"}
      </button>
      <span class="name">
        <ValueBox
          {editing}
          box={{ field: -1, key: "name" }}
          value={register?.name ?? sheet.name(node)}
          short={openName}
          label="Register name"
          disabled={isBroken}
        />
      </span>
      <span class="address">
        <ValueBox
          {editing}
          box={{ field: -1, key: "address" }}
          value={addressText(register?.address ?? map.addressOf(node))}
          label="Address"
          disabled={isBroken}
        />
      </span>
    </div>
    <button
      class="target"
      id="register-{node}"
      aria-expanded="true"
      aria-label={label}
      onclick={click}
    >
      <Bars {map} {fields} width={sheet.width(node)} active={activeField} broken={isBroken} />
    </button>
  </div>
  <OpenRegister {map} {sheet} {node} {fields} {isBroken} />
{:else}
  <button
    class={[
      "row target",
      {
        broken: isBroken,
        selected: isSelected && map.host.source !== "closed",
        marked: isTarget,
      },
    ]}
    id="register-{node}"
    aria-expanded="false"
    aria-label={label}
    onclick={click}
    onfocus={() => !isSelected && map.host.select({ node, field: -1 }, false)}
  >
    <span class="identity" style:--depth={depthOf(node)}>
      <span class="sign">{isBroken ? "!" : ""}</span>
      <span class="name">
        {#if name === fullName}<Marked parts={markText(name, map.parsed)} />{:else}{name}{/if}
      </span>
      <span class="address"><Marked parts={offset} /></span>
      {#if hit}
        <span class="preview">
          <Marked parts={markText(hit.name, map.parsed)} />
          [{bitsOf(hit)}] · {hit.software} · {resetOf(hit)}
        </span>
      {/if}
    </span>
    <Bars {map} {fields} width={sheet.width(node)} active={activeField} broken={isBroken} />
  </button>
{/if}

<style>
  .row {
    display: grid;
    grid-template-columns: var(--name) minmax(0, 1fr);
    align-items: center;
    width: 100%;
    min-height: 42px;
  }
  .row:has(:global(.numbers)) {
    min-height: 88px;
  }
  .row:has(.preview) {
    min-height: 64px;
  }
  .row :global(.bars) {
    min-width: 0;
  }
  .open,
  .selected,
  .marked,
  .target.row:focus-visible,
  .target.row:hover {
    background: var(--hover);
    box-shadow: -8px 0 var(--hover);
  }
  .marked {
    box-shadow:
      inset 2px 0 var(--focus),
      -8px 0 var(--hover);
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
  .name {
    overflow: hidden;
    font-size: var(--name-size);
    white-space: nowrap;
  }
  .selected .name,
  .target:focus-visible .name {
    color: var(--focus);
    font-weight: 500;
  }
  .selected .name,
  .marked .name,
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
  .sign,
  .broken .fold {
    color: var(--bad);
    font-size: 18px;
    font-weight: 600;
  }
  .heading {
    display: grid;
    grid-template-columns: var(--gutter) minmax(0, 1fr) var(--whole-address, 100px);
    align-items: center;
    padding-right: var(--name-gap);
  }
  .heading > .name,
  .heading > .address {
    --box: 0;
    height: 32px;
  }
  .heading .address {
    --box: 0 0 0 4px;
    font-size: var(--address-size, 13px);
  }
  .heading .name {
    color: var(--focus);
    font-weight: 500;
    text-overflow: ellipsis;
  }
  .fold {
    height: 36px;
    margin-left: -2px;
    color: var(--focus);
    text-align: center;
  }
  .broken .heading .name,
  .broken .heading .address {
    opacity: 0.68;
  }
  @media (width < 720px) {
    .row {
      grid-template-columns: minmax(0, 1fr);
      gap: 5px;
      align-content: center;
      min-height: 66px;
    }
    .row:has(:global(.numbers)) {
      min-height: 112px;
    }
    .row:has(.preview) {
      min-height: 88px;
    }
    .open {
      gap: 0;
    }
    .identity {
      grid-template-columns: calc(var(--gutter) + var(--depth) * 12px) minmax(0, 1fr) 44px;
    }
    .heading {
      grid-template-columns: 24px minmax(0, 1fr) 100px;
      height: 34px;
      padding-bottom: 8px;
      padding-right: 24px;
    }
    .heading > .name,
    .heading > .address {
      height: 26px;
    }
  }
</style>
