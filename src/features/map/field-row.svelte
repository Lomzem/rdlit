<script lang="ts">
  import type { EnumMember, Field } from "#features/compile";
  import { bitsIn, ValueBox } from "#features/edit";
  import CommandMenu from "#lib/ui/command-menu.svelte";
  import AccessSelect from "./access-select.svelte";
  import type { MapState } from "./map.svelte.ts";
  import { hexOf } from "#lib/hex.ts";
  import { balancedName } from "./strip.ts";

  interface Props {
    map: MapState;
    field: Field;
    index: number;
    members: readonly EnumMember[];
    /** Whether the Tab key stops at this row. */
    isStop: boolean;
    disabled: boolean;
  }

  let { map, field, index, members, isStop, disabled }: Props = $props();

  let nameWidth = $state(0);

  const { editing } = $derived(map.host);
  /** The label of the draft takes the place of the name. */
  const isCovered = $derived.by(() => {
    const box = { field: index, key: "bits" } as const;
    if (editing.textIn(box) === undefined) return false;
    return editing.isWrong(box) || editing.also.length > 0;
  });
  const reset = $derived(field.reset === undefined ? "" : hexOf(field.reset));
  /** A reset from a signal or another field has no number to edit. */
  const source = $derived(field.resetSource || "—");
  const decoded = $derived(editing.word === undefined ? undefined : bitsIn(editing.word, field));
  const shown = $derived(decoded ?? field.reset);
  const member = $derived(members.find(({ value }) => value === shown)?.name ?? "—");
  const key = $derived(decoded === undefined ? "reset" : "value");
  const commands = $derived(
    members.map(({ name, value }) => ({
      value: name,
      label: `${hexOf(value)}　${name}`,
      onselect: () => {
        editing.set({ field: index, key }, hexOf(value));
        return map.focusBox({ field: index, key });
      },
    })),
  );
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
  {#if members.length > 0}
    <span class="member">
      <CommandMenu {commands} after="none">
        {#snippet trigger({ props })}
          <button
            {...props}
            tabindex="-1"
            disabled={disabled || (!editing.canEdit && key === "reset")}
          >
            {member} ⌄
          </button>
        {/snippet}
      </CommandMenu>
    </span>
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
<span role="cell">
  <ValueBox
    {editing}
    box={{ field: index, key }}
    value={decoded === undefined ? reset : hexOf(decoded)}
    label="{field.name} {key}"
    placeholder={source}
    tabindex={-1}
    {disabled}
  />
</span>

<style>
  span {
    --box: 0 4px;
    min-width: 0;
    height: 100%;
  }
  span[role="cell"]:first-child {
    --box: 0 4px 0 8px;
  }
  span[role="cell"]:last-child {
    --box: 0 7px 0 4px;
    text-align: right;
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
  .member {
    display: grid;
    flex: none;
    align-items: center;
    max-width: 48%;
    margin-right: 6px;
    color: var(--quiet);
    font-size: 13px;
  }
  .member button {
    overflow: hidden;
    height: 100%;
    text-overflow: ellipsis;
  }
  .member button:hover {
    color: var(--focus);
  }
  @media (width <= 1100px) {
    span,
    span[role="cell"]:last-child {
      --box: 0 1px;
    }
    span[role="cell"]:first-child {
      --box: 0 1px 0 6px;
    }
    span[role="cell"]:last-child {
      --box: 0 7px 0 1px;
    }
  }
  @media (width < 720px) {
    .name {
      font-size: 12px;
    }
    span[role="cell"]:last-child {
      --box: 0 5px 0 4px;
    }
  }
  @media (width < 720px) {
    .small {
      font-size: 12px;
    }
  }
</style>
