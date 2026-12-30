<script lang="ts">
  import { addressParts, type Sheet } from "#features/compile";
  import { addressText, ValueBox } from "#features/edit";
  import Bars from "./bars.svelte";
  import type { MapState } from "./map.svelte.ts";
  import OpenRegister from "./open-register.svelte";
  import { elementOf, otherFact } from "./numbers.ts";

  let { map, sheet, node }: { map: MapState; sheet: Sheet; node: number } = $props();

  const fields = $derived(map.fieldsOf(node));
  const { editing } = $derived(map.host);
  const register = $derived(editing.register);
  const isBroken = $derived(map.host.broken.has(node));
  const isSelected = $derived(map.host.selected?.node === node);
  const address = $derived(addressParts(map.addressOf(node)));
  const context = $derived.by(() => {
    const names: string[] = [];
    for (let at = sheet.parent(node); at >= 0; at = sheet.parent(at)) {
      const index = sheet.count(at) > 1 ? elementOf(sheet.dimensions(at), map.elementOf(at)) : "";
      names.unshift(sheet.name(at) + index);
    }
    if (!names.length || sheet.hasGroup(node)) names.push(sheet.folder(node));
    return names.join(" / ");
  });
  const fullName = $derived(`${sheet.name(node)} ${sheet.dimensions(node)}`.trim());
  const displayName = $derived(sheet.settings({ node, field: -1 }).get("name"));
  /** What another compiler does with it. */
  const others = $derived.by(() => {
    const numbers = map.otherNumbersOf(node, { first: 0, last: sheet.count(node) - 1 });
    return [...numbers, ...sheet.notes(node)].map(otherFact);
  });
  const change = $derived(map.marks?.of(node));
  const changed = $derived(change ? map.marks?.under(node) : undefined);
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
  const activeField = $derived(isSelected ? (map.host.selected?.field ?? -1) : -1);

  function keydown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const { target, key } = event;
    if (key === "Escape") {
      event.preventDefault();
      void map.escapeRegister(target);
    } else if (key === "Enter" && target instanceof HTMLInputElement) {
      event.preventDefault();
      void map.enterHeading(target.dataset.key);
    }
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
    }
  }

  function click(event: MouseEvent) {
    const bits = event.target instanceof Element ? event.target.closest("[data-field]") : null;
    const field = Number(bits?.getAttribute("data-field") ?? -1);
    if (map.host.source === "below" || isBroken) map.host.select({ node, field }, false);
    else if (field >= 0) void map.open(node, field);
    else if (fields.length) void map.focusBox({ field: Math.max(0, activeField), key: "field" });
    else void map.focusBox({ field: -1, key: "name" });
  }
</script>

<div class={["open", { broken: isBroken }]}>
  <div class="navigation" role="presentation" data-register-editor onkeydown={keydown}>
    <button
      class="back"
      data-keeps-draft
      aria-label="Back to registers"
      title="Back to registers · Esc"
      onclick={() => map.close()}
    >
      <svg width="17" height="17" viewBox="0 0 20 20" aria-hidden="true">
        <path d="M17 10H3m6-6-6 6 6 6" />
      </svg>
      Registers
    </button>
    <span class="context" title={context}>{context}</span>
    <button
      class="step"
      data-keeps-draft
      aria-label="Previous register"
      aria-keyshortcuts="Alt+Shift+ArrowUp"
      title="Previous register · Alt Shift ↑"
      disabled={map.adjacent(-1) === undefined}
      onclick={() => map.stepRegister(-1)}
    >
      <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
        <path d="m12 5-5 5 5 5" />
      </svg>
    </button>
    <button
      class="step"
      data-keeps-draft
      aria-label="Next register"
      aria-keyshortcuts="Alt+Shift+ArrowDown"
      title="Next register · Alt Shift ↓"
      disabled={map.adjacent(1) === undefined}
      onclick={() => map.stepRegister(1)}
    >
      <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
        <path d="m8 5 5 5-5 5" />
      </svg>
    </button>
  </div>
  <div class="heading" role="presentation" data-register-editor onkeydown={keydown}>
    <h1
      class="name"
      aria-label={fullName}
      {@attach map.observeOpenName}
      style:--characters={(register?.name ?? sheet.name(node)).length}
    >
      <ValueBox
        {editing}
        box={{ field: -1, key: "name" }}
        value={register?.name ?? sheet.name(node)}
        short={map.openName(node)}
        label="Register name"
        tabindex={map.properties === -1 ? -1 : 0}
        disabled={isBroken}
      />
    </h1>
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
    {@attach map.observeOpenBar}
    id="register-{node}"
    aria-expanded="true"
    aria-describedby={activeField >= 0 ? "current-field" : undefined}
    onkeydown={navigate}
    onblur={() => map.host.arranging.leaveFieldName()}
    aria-label={label}
    onclick={click}
  >
    <Bars {map} {sheet} {node} {fields} {changed} active={activeField} broken={isBroken} detail />
  </button>
</div>
<span class="current-field" id="current-field" aria-live="polite">
  {#if fields[activeField]}{fields[activeField]?.name} [{fields[activeField]?.bits}]{/if}
</span>
<OpenRegister {map} {sheet} {node} {fields} {isBroken} />

<style>
  .current-field {
    position: absolute;
    clip-path: inset(50%);
    height: 1px;
    width: 1px;
    overflow: hidden;
  }
  .open {
    anchor-name: --open-row;
    padding-bottom: 0;
  }
  .navigation {
    display: flex;
    align-items: center;
    gap: 5px;
    color: var(--quiet);
  }
  .navigation button {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    height: 38px;
    flex: none;
  }
  .navigation button:hover:enabled {
    background: var(--hover);
    color: var(--fg);
  }
  .navigation svg {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.6;
  }
  .step {
    border: 1px solid var(--line);
    width: 40px;
  }
  .back {
    padding-right: 8px;
  }
  .context {
    overflow: hidden;
    margin-right: auto;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  .context::before {
    content: "/";
    margin-right: 12px;
    color: var(--line-strong);
  }
  .open .target {
    display: block;
    width: 100%;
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
  .heading {
    display: flex;
    position: relative;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px 18px;
    margin: 12px 0 29px;
  }
  .heading .name,
  .heading .address {
    --box: 0 3px;
    height: 42px;
  }
  .heading .address {
    width: 21ch;
    color: var(--quiet);
    font: 16px var(--font-number);
    text-align: left;
  }
  .heading .name {
    overflow: hidden;
    font: 500 var(--open-size) var(--font-source);
    white-space: nowrap;
    width: min(100%, max(6ch, calc(var(--characters) * 1ch + 10px)));
    flex: 0 1 auto;
    min-width: 0;
    letter-spacing: -0.03em;
  }
  .heading .name:focus-within {
    flex-grow: 1;
  }
  .path {
    --box: 0 2px;
    position: absolute;
    inset: 0;
    z-index: 2;
    background: var(--pad);
  }
  .broken .heading .name,
  .broken .heading .address {
    opacity: 0.68;
  }
  @media (width < 720px) {
    .navigation button {
      height: 44px;
    }
    .step {
      width: 44px;
    }
    .heading {
      display: grid;
      grid-template-columns: minmax(0, 1fr);
      margin: 10px 0 27px;
      gap: 0;
    }
    .heading .name {
      width: 100%;
      height: 34px;
    }
    .heading .address {
      font-size: 14px;
      height: 30px;
    }
  }
</style>
