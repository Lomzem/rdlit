<script lang="ts">
  import type { Sheet, Field } from "#features/compile";
  import { ValueBox } from "#features/edit";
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

  const { editing } = $derived(map.host);
  /** The label of the draft takes the place of the name. */
  const isCovered = $derived.by(() => {
    const box = { field: index, key: "bits" } as const;
    if (editing.textIn(box) === undefined) return false;
    return editing.isWrong(box) || editing.also.length > 0;
  });
  const short = $derived(balancedName(field.name, nameWidth - 10, map.measureField));
</script>

<span role="cell">
  <ValueBox
    {editing}
    box={{ field: index, key: "bits" }}
    value={field.bits}
    label="{field.name} bits"
    tabindex={-1}
    {disabled}
  />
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
      tabindex={isStop ? 0 : -1}
      {disabled}
    />
  </span>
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
  span[role="cell"]:first-child {
    --box: 0 4px 0 8px;
  }
  .field {
    display: flex;
    white-space: nowrap;
  }
  .covered {
    anchor-name: --covered;
    opacity: 0;
  }
  .name {
    flex: 1;
  }
  @media (width <= 1100px) {
    span {
      --box: 0 1px;
    }
    span[role="cell"]:first-child {
      --box: 0 1px 0 6px;
    }
  }
  @media (width < 720px) {
    .small {
      font-size: 12px;
    }
  }
</style>
