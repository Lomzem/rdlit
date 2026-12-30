<script lang="ts">
  import { addressParts, type Sheet } from "#features/compile";
  import { addressText, ValueBox } from "#features/edit";
  import Bars from "./bars.svelte";
  import { markAddress, markText, matchingField } from "./find.ts";
  import type { MapState } from "./map.svelte.ts";
  import Marked from "./marked.svelte";
  import OpenRegister from "./open-register.svelte";
  import { otherFact, resetOf } from "./numbers.ts";
  import { shortName } from "./strip.ts";

  let { map, sheet, row }: { map: MapState; sheet: Sheet; row: number } = $props();

  const node = $derived(map.rows?.node(row) ?? 0);
  const height = $derived(map.rows?.bodyHeight(row) ?? 0);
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
  const displayName = $derived(sheet.settings({ node, field: -1 }).get("name"));
  const depth = $derived(map.searching ? 0 : sheet.depth(node));
  const nameRoom = $derived(map.nameWidth - map.frame.nameMargin - depth * map.frame.indent);
  const displayRoom = $derived(
    displayName ? Math.min(nameRoom / 3, map.measureOthers(displayName) + 10) : 0,
  );
  const name = $derived(shortName(fullName, nameRoom - displayRoom, map.measureName));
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

  /** The page moves with a selection, so a press of the mouse waits for the click. */
  function focus() {
    if (!isSelected && !map.isPressed) map.host.select({ node, field: -1 }, false);
  }

  function keydown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing) return;
    const { target, key } = event;
    if (!(target instanceof HTMLInputElement) || (key !== "Enter" && key !== "Escape")) return;
    event.preventDefault();
    if (key === "Escape") void map.escapeRegister(target);
    else void map.enterHeading(target.dataset.key);
  }

  function navigate(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || isBroken) return;
    if (event.ctrlKey || event.altKey || event.metaKey || event.getModifierState("AltGraph"))
      return;
    if (map.host.arranging.typeFieldName(node, event.key, event.shiftKey)) {
      event.preventDefault();
      return;
    }
    if (event.shiftKey) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      map.host.arranging.leaveFieldName();
      void map.stepField(event.key === "ArrowDown" ? 1 : -1);
    } else if (event.key === "Enter" && fields.length) {
      event.preventDefault();
      void map.focusBox({ field: Math.max(0, activeField), key: "field" });
    }
  }

  const isChosen = $derived(map.host.arranging.chosen.includes(node));

  function click(event: MouseEvent) {
    if (map.takeClick(node, event)) return;
    const bits = event.target instanceof Element ? event.target.closest("[data-field]") : null;
    const field = Number(bits?.getAttribute("data-field") ?? -1);
    if (map.host.source === "below" || isBroken) map.host.select({ node, field }, false);
    else if (field >= 0) void map.open(node, field);
    else if (event.detail === 0) void map.toggle(node);
    else if (!isOpen) void map.open(node);
  }
</script>

{#if isOpen}
  <div class={["row open", { broken: isBroken }]} style:--height="{height}px">
    <div class="heading" role="presentation" data-register-editor onkeydown={keydown}>
      <button
        class="fold"
        aria-label="Collapse register"
        data-map-shortcut="addRegister"
        onclick={() => map.close()}
      >
        {isBroken ? "!" : "⌄"}
      </button>
      <span class="name">
        <ValueBox
          {editing}
          box={{ field: -1, key: "name" }}
          value={register?.name ?? sheet.name(node)}
          short={map.openName(node)}
          label="Register name"
          tabindex={map.properties === -1 ? -1 : 0}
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
      {#if map.editsFolder}
        <span
          class="path"
          onfocusout={({ relatedTarget }) => {
            if (!(relatedTarget instanceof Element && relatedTarget.closest("[data-keeps-draft]")))
              map.editsFolder = false;
          }}
        >
          <ValueBox
            {editing}
            box={{ field: -1, key: "folder" }}
            value={sheet.group(node) ?? ""}
            label="Group"
          />
        </span>
      {/if}
    </div>
    <button
      class="target"
      id="register-{node}"
      aria-expanded="true"
      aria-describedby={activeField >= 0 ? "current-field" : undefined}
      onkeydown={navigate}
      onblur={() => map.host.arranging.leaveFieldName()}
      aria-label={label}
      onclick={click}
    >
      <Bars {map} {sheet} {node} {fields} {changed} active={activeField} broken={isBroken} />
    </button>
  </div>
  <span class="current-field" id="current-field" aria-live="polite">
    {#if fields[activeField]}{fields[activeField]?.name} [{fields[activeField]?.bits}]{/if}
  </span>
  <OpenRegister {map} {sheet} {node} {fields} {isBroken} />
{:else}
  <button
    class={[
      "row target",
      {
        broken: isBroken,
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
          {#if name === fullName}<Marked parts={markText(name, map.parsed)} />{:else}{name}{/if}
        </span>
        {#if displayName}<span class="display">{displayName}</span>{/if}
      </span>
      <span class="address"><Marked parts={offset} /></span>
      {#if hit}
        <span class="preview">
          <Marked parts={markText(hit.name, map.parsed)} />
          [{hit.bits}] · {hit.software} · {resetOf(hit)}
        </span>
      {/if}
    </span>
    <Bars {map} {sheet} {node} {fields} {changed} active={activeField} broken={isBroken} />
  </button>
{/if}

<style>
  .current-field {
    position: absolute;
    clip-path: inset(50%);
    height: 1px;
    width: 1px;
    overflow: hidden;
  }
  .row {
    display: grid;
    grid-template-columns: var(--name) minmax(0, 1fr);
    align-items: center;
    width: 100%;
    min-height: var(--height);
  }
  .row.open {
    anchor-name: --open-row;
    border-top: 1px solid var(--line-strong);
    border-bottom: 1px solid var(--line);
    background: var(--head);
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
  .sign,
  .broken .fold {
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
  .heading {
    display: grid;
    position: relative;
    align-self: stretch;
    grid-template-columns: var(--open-gutter, 21px) minmax(0, 1fr) var(--whole-address, 100px);
    align-items: center;
    padding-right: var(--open-gap, 20px);
  }
  .heading > .name,
  .heading > .address {
    --box: 0 2px;
    height: 32px;
  }
  .heading .address {
    --box: 0 3px 0 2px;
    font-size: var(--address-size, 13px);
  }
  .heading .name {
    font-size: var(--open-size);
    text-overflow: ellipsis;
  }
  .path {
    --box: 0 2px;
    position: absolute;
    inset: 0 5px 0 21px;
    z-index: 2;
    background: var(--pad);
  }
  .fold {
    width: 22px;
    height: 36px;
    color: var(--fg);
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
    }
    .row.open {
      grid-template-columns: minmax(0, 1fr);
      gap: 0;
    }
    .identity {
      grid-template-columns: calc(var(--gutter) + var(--depth) * 12px) minmax(0, 1fr) 44px;
    }
    .heading {
      grid-template-columns: 24px minmax(0, 1fr) 100px;
      height: 34px;
      padding: 0 24px 8px 0;
    }
    .fold {
      width: 24px;
      margin: -5px 0 -5px -2px;
    }
    :global(.below) .address {
      padding-right: 7px;
    }
    .heading > .name,
    .heading > .address {
      height: 26px;
    }
  }
</style>
