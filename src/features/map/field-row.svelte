<script lang="ts">
  import type { Sheet, Field } from "#features/compile";
  import { ValueBox } from "#features/edit";
  import BitRange from "./bit-range.svelte";
  import ResetCell from "./reset-cell.svelte";
  import AccessSelect from "./access-select.svelte";
  import type { MapState } from "./map.svelte.ts";
  import { balancedName } from "./strip.ts";

  interface Props {
    map: MapState;
    field: Field;
    index: number;
    sheet: Sheet;
    node: number;
    /** Whether the Tab key stops at this row. */
    isStop: boolean;
    disabled: boolean;
  }

  let { map, field, index, sheet, node, isStop, disabled }: Props = $props();

  let nameWidth = $state(0);
  let rangeOpen = $state(false);

  const { editing } = $derived(map.host);
  const bits = $derived({ field: index, key: "bits" } as const);
  const editable = $derived(!disabled && editing.canEdit);

  function openRange(event: KeyboardEvent) {
    if (
      !editable ||
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229 ||
      event.getModifierState("AltGraph") ||
      !event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.key !== "ArrowDown"
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    rangeOpen = true;
  }
  /** The label of the draft takes the place of the name. */
  const isCovered = $derived.by(() => {
    if (editing.textIn(bits) === undefined) return false;
    return editing.isWrong(bits) || editing.also.length > 0;
  });
  const displayName = $derived(sheet.settings({ node, field: index }).get("name"));
  const short = $derived(balancedName(field.name, nameWidth - 10, map.measureField));
</script>

<span
  class={["bits", { long: field.bits.length > 5 }]}
  role="cell"
  tabindex="-1"
  onkeydown={openRange}
  aria-keyshortcuts={editable ? "Alt+ArrowDown" : undefined}
>
  <ValueBox
    {editing}
    box={bits}
    value={field.bits}
    label="{field.name} bits"
    tabindex={-1}
    {disabled}
  />
  {#if editable}
    <button
      data-range
      data-key="bitRange"
      data-keeps-draft={editing.textIn(bits) !== undefined || undefined}
      tabindex="-1"
      aria-label="{field.name} bit range"
      aria-haspopup="dialog"
      aria-expanded={rangeOpen}
      title="Bit range · Alt+↓"
      onclick={() => (rangeOpen = true)}
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        aria-hidden="true"
      >
        <path d="M1 5h3m3 0h8M1 11h8m3 0h3" />
        <circle cx="5.5" cy="5" r="1.7" />
        <circle cx="10.5" cy="11" r="1.7" />
      </svg>
    </button>
    {#if rangeOpen}
      <BitRange
        {editing}
        {sheet}
        {node}
        {field}
        box={bits}
        onfinish={() => {
          rangeOpen = false;
          void map.focusBox(bits);
        }}
      />
    {/if}
  {/if}
</span>
<span class={["field small", { covered: isCovered }]} role="cell">
  <span class="name" bind:clientWidth={nameWidth}>
    <ValueBox
      {editing}
      id="field-{index}"
      box={{ field: index, key: "field" }}
      value={field.name}
      {short}
      label="{field.name} name"
      tabindex={isStop && map.properties !== index ? 0 : -1}
      {disabled}
    />
  </span>
  {#if displayName}
    <label for="field-{index}" class="display" title={displayName}>{displayName}</label>
  {/if}
</span>
<span class="small" role="cell">
  <AccessSelect
    key="software"
    value={field.software}
    codes={["rw", "r", "w", "w1c"]}
    label="{field.name} SW"
    tabindex={-1}
    disabled={disabled || !editing.canEdit}
    onchange={(code) => editing.set({ field: index, key: "software" }, code)}
  />
</span>
<span class="small" role="cell">
  <AccessSelect
    key="hardware"
    value={field.hardware}
    codes={["r", "rw", "w", "na"]}
    label="{field.name} HW"
    tabindex={-1}
    disabled={disabled || !editing.canEdit}
    onchange={(code) => editing.set({ field: index, key: "hardware" }, code)}
  />
</span>
<ResetCell {map} {sheet} {node} {index} {field} {disabled} />

<style>
  span {
    --box: 0 4px;
    min-width: 0;
    height: 100%;
  }
  .bits {
    --box: 0 3px 0 5px;
    display: flex;
    font: 12px var(--font-source);
    text-align: right;
  }
  .long {
    --box: 0;
    font-size: 11px;
  }
  .bits :global(.box) {
    flex: 1;
    max-width: 55px;
  }
  button[data-keeps-draft] {
    anchor-name: --draft;
  }
  button {
    display: grid;
    place-items: center;
    flex: none;
    width: 24px;
    color: var(--quiet);
  }
  button:hover,
  button[aria-expanded="true"] {
    color: var(--focus);
    background: var(--hover);
  }
  .field {
    container-type: inline-size;
    display: flex;
    white-space: nowrap;
  }
  .display {
    display: none;
  }
  @container (width >= 230px) {
    .display {
      display: block;
      align-self: center;
      min-width: 0;
      cursor: text;
      text-overflow: ellipsis;
      flex: 1;
      overflow: hidden;
      color: var(--quiet);
    }
  }
  .covered {
    anchor-name: --covered;
    opacity: 0;
  }
  .name {
    flex: 1;
    font-family: var(--font-source);
    font-weight: 400;
  }
  @media (width <= 1100px) {
    span {
      --box: 0 1px;
    }
  }
  @media (width < 720px) {
    .bits {
      --box: 0 2px;
    }
    .long {
      --box: 0;
      font-size: 10px;
    }
    .long button {
      width: 20px;
    }
    .small {
      font-size: 12px;
    }
  }
</style>
