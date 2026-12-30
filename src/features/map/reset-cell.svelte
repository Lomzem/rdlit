<script lang="ts">
  import { flushSync } from "svelte";
  import {
    resetName,
    type Field,
    type Sheet,
    type ResetMember,
    type ResetValue,
  } from "#features/compile";
  import { bitsIn, ValueBox } from "#features/edit";
  import { hexOf } from "#lib/hex.ts";
  import CommandMenu, { type Command } from "#lib/ui/command-menu.svelte";
  import { grouped, PAGE_SIZE } from "#lib/ui/commands.ts";
  import { enumCommands } from "./enum-commands.ts";
  import type { MapState } from "./map.svelte.ts";
  import { moveInFields } from "./cells.ts";
  import { observeBox } from "./observe.ts";
  import { balancedName } from "./strip.ts";

  interface Props {
    map: MapState;
    sheet: Sheet;
    node: number;
    field: Field;
    index: number;
    disabled: boolean;
  }
  let { map, sheet, node, field, index, disabled }: Props = $props();
  let width = $state(0);
  let openedNode = $state(-1);
  let menu = $state<ReturnType<typeof CommandMenu>>();
  let cell: HTMLElement | undefined;
  const isMenuMounted = $derived(openedNode === node);
  const { editing } = $derived(map.host);
  const at = $derived({ node, field: index });
  const encode = $derived(sheet.settings(at).get("encode"));
  const known = $derived(map.host.enumsOf(at, "resets"));
  const decoded = $derived(editing.word === undefined ? undefined : bitsIn(editing.word, field));
  const box = $derived({ field: index, key: decoded === undefined ? "reset" : "value" } as const);
  const number = $derived(decoded ?? field.reset);
  const value = $derived(number === undefined ? "" : hexOf(number));
  const source = $derived(field.resetSource);
  const binding = $derived(field.reset === undefined ? "" : source);
  const [type, variant] = $derived(binding.split("::"));
  const unassigned = $derived(decoded === undefined && !binding && !encode);
  const members = $derived(decoded === undefined ? [] : sheet.members(node, index));
  const label = $derived(
    decoded === undefined
      ? binding || encode || "Enum"
      : (members.find((member) => member.value === decoded)?.name ?? "—"),
  );
  // The numeric box always reserves three digits, even beside a long name.
  const short = $derived(
    value.length <= 3 || width <= 9 ? value : balancedName(value, width - 9, map.measureField),
  );
  const measure = observeBox((entry) => (width = entry.contentRect.width));

  function mountMenu() {
    if (openedNode !== node) flushSync(() => (openedNode = node));
    return cell?.querySelector<HTMLElement>(`[data-key="${box.key}-menu"]`);
  }

  function registerMenu(element: HTMLElement) {
    cell = element;
    const handle = {
      openChoices(edge: "first" | "last" = "first") {
        const trigger = mountMenu();
        trigger?.focus({ preventScroll: true });
        menu?.openChoices(edge);
      },
    };
    map.resetMenus[index] = handle;
    return () => {
      if (cell === element) cell = undefined;
      if (map.resetMenus[index] === handle) map.resetMenus[index] = undefined;
    };
  }

  function openByKey(event: KeyboardEvent) {
    if (event.isComposing || event.keyCode === 229 || event.getModifierState("AltGraph")) return;
    const { key } = event;
    const arrow = key === "ArrowUp" || key === "ArrowDown";
    if (!arrow && key !== "Enter" && key !== " ") return;
    event.preventDefault();
    event.stopPropagation();
    if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    if (arrow && moveInFields(event)) return;
    const trigger = mountMenu();
    trigger?.focus({ preventScroll: true });
    menu?.openChoices(key === "ArrowUp" ? "last" : "first");
  }

  function openByClick(event: MouseEvent) {
    event.preventDefault();
    event.stopPropagation();
    const trigger = mountMenu();
    trigger?.focus({ preventScroll: true });
    menu?.openChoices("none");
  }

  function set(next: ResetValue) {
    editing.setReset(index, next);
    return map.focusBox({ field: index, key: "reset" });
  }

  const { actions, assign } = $derived(
    isMenuMounted ? enumCommands(map, index, known, encode, "row") : { actions: [], assign: [] },
  );
  const commands = $derived.by((): readonly Command[] => {
    if (!isMenuMounted) return [];
    if (decoded !== undefined) {
      const ordered =
        members.length <= PAGE_SIZE
          ? members
          : members.toSorted((a, b) => Number(b.value === decoded) - Number(a.value === decoded));
      return ordered.map(({ name, value: bits }) => ({
        label: name,
        typeahead: name,
        value: name,
        key: hexOf(bits),
        onselect: () => {
          editing.set({ field: index, key: "value" }, hexOf(bits));
          return map.focusBox({ field: index, key: "value" });
        },
      }));
    }
    if (!known) return [];
    const preferred = type || encode;
    const available = known.resetChoices;
    const compact = available.length <= 5;
    // Keep the current name on the first page, even in an enum with hundreds of members.
    const rank = (member: ResetMember) => {
      if (member.type !== preferred) return 0;
      return !compact && member.name === variant ? 2 : 1;
    };
    const choices = available.toSorted((a, b) => rank(b) - rank(a));
    const variants = choices.map((member) => {
      const name = resetName(member);
      return {
        value: name,
        label: name,
        typeahead: member.name,
        key: hexOf(member.value),
        onselect: () => set(member),
      };
    });
    const list: Command[] = [];
    if (binding)
      list.push({
        value: "literal",
        label: "Use number",
        key: value,
        onselect: () => set(field.reset),
      });
    if (value || source)
      list.push({
        value: "clear",
        label: "Clear reset",
        onselect: () => set(undefined),
      });
    // Show a short current enum first. Keep the reset and enum actions above long lists.
    if (compact) return grouped(variants, list, actions);
    const current = choices.filter((member) => member.type === preferred).length;
    const first = current <= 2 ? current : 0;
    return grouped(variants.slice(0, first), list, actions, variants.slice(first));
  });
</script>

{#snippet triggerContent()}
  {#if decoded === undefined && binding}
    <span class="choice">{type}::</span><span class="variant">{variant}</span>
  {:else if !unassigned}
    <span class="choice">{label}</span>
  {/if}
  <svg
    aria-hidden="true"
    width="14"
    height="14"
    viewBox="0 0 14 14"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
  >
    <path d="m3 5 4 4 4-4" />
  </svg>
{/snippet}

<span
  role="cell"
  class={["reset", { assigned: !unassigned && (decoded === undefined || members.length > 0) }]}
  {@attach registerMenu}
>
  <span
    class="number"
    {@attach value.length > 3 ? measure : undefined}
    style:--digits={Math.max(3, (value || source).length)}
  >
    <ValueBox
      {editing}
      {box}
      {value}
      {short}
      label="{field.name} {box.key}"
      placeholder={field.reset === undefined && source ? source : "—"}
      tabindex={-1}
      {disabled}
    />
  </span>
  {#if decoded === undefined || members.length}
    {#if isMenuMounted}
      <CommandMenu
        bind:this={menu}
        searchChoices
        onarrow={(event) => !!moveInFields(event)}
        {commands}
        extra={
          decoded === undefined && assign.length ? { label: "Assign", commands: assign } : undefined
        }
        wrap
        after="none"
        isReady={decoded !== undefined || known !== undefined}
        onopen={() => {
          map.selectField(node, index);
          if (decoded === undefined) map.host.ask("resets");
        }}
      >
        {#snippet trigger({ props })}
          <button
            {...props}
            tabindex="-1"
            data-key="{box.key}-menu"
            disabled={disabled || (!editing.canEdit && decoded === undefined)}
            class={{
              bound: decoded === undefined && binding !== "",
              "secondary-action": unassigned,
            }}
            title={label}
            aria-label="{field.name} {box.key} enum{label === 'Enum' ? '' : ` ${label}`}"
          >
            {@render triggerContent()}
          </button>
        {/snippet}
      </CommandMenu>
    {:else}
      <button
        type="button"
        tabindex="-1"
        data-key="{box.key}-menu"
        aria-haspopup="menu"
        aria-expanded="false"
        disabled={disabled || (!editing.canEdit && decoded === undefined)}
        class={{ bound: decoded === undefined && binding !== "", "secondary-action": unassigned }}
        title={label}
        aria-label="{field.name} {box.key} enum{label === 'Enum' ? '' : ` ${label}`}"
        onkeydown={openByKey}
        onclick={openByClick}
      >
        {@render triggerContent()}
      </button>
    {/if}
  {/if}
</span>

<style>
  .reset {
    display: flex;
    min-width: 0;
  }
  .number {
    --box: 0 4px;
    flex: 1 1 calc(var(--digits) * 1ch + 9px);
    min-width: calc(3ch + 9px);
    height: 44px;
  }
  button {
    display: flex;
    align-items: center;
    justify-content: center;
    min-width: 36px;
    height: 44px;
    padding-inline: 4px;
    color: var(--quiet);
    font: 13px var(--font-label);
    white-space: nowrap;
  }
  svg {
    flex: none;
  }
  .secondary-action {
    flex: 0 0 44px;
  }
  .assigned svg {
    margin-left: 4px;
  }
  .choice,
  .variant {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .variant {
    flex: none;
    max-width: calc(100% - 18px);
  }
  .bound {
    color: var(--focus);
    font-weight: 500;
  }
  button:hover:not(:disabled),
  button[aria-expanded="true"] {
    color: var(--focus);
    background: var(--hover);
  }
  @container fields (width < 780px) {
    .secondary-action {
      flex: 0 0 32px;
      min-width: 32px;
    }
    .assigned {
      flex-direction: column;
    }
    .assigned .number {
      flex: none;
    }
    .assigned button {
      align-self: end;
      max-width: calc(100cqw - 100px);
      font-family: var(--font-source);
    }
  }
</style>
