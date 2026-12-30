<script lang="ts" module>
  export type { Command } from "./commands.ts";

  export function choiceEdge(event: KeyboardEvent, move?: (event: KeyboardEvent) => boolean) {
    const { key } = event;
    const arrow = key === "ArrowUp" || key === "ArrowDown";
    if (!arrow && key !== "Enter" && key !== " ") return;
    event.stopPropagation();
    if (event.isComposing || event.keyCode === 229 || event.getModifierState("AltGraph")) return;
    event.preventDefault();
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    if ((arrow || (key === "Enter" && event.shiftKey)) && move?.(event)) return;
    if (event.shiftKey) return;
    return key === "ArrowUp" ? "last" : "first";
  }
</script>

<script lang="ts">
  import { createTypeahead, isTypeaheadKey } from "@ui-sdk/core";
  import CommandPages from "./command-pages.svelte";
  import { PAGE_SIZE, grouped, type CommandGroup, type Command } from "./commands.ts";
  import {
    createMenuController,
    Menu,
    MenuContent,
    MenuItem,
    MenuSeparator,
    MenuTrigger,
  } from "@ui-sdk/svelte/menu";
  import type { ComponentProps, Snippet } from "svelte";

  type TriggerProps = Parameters<NonNullable<ComponentProps<typeof MenuTrigger>["render"]>>[0];

  interface Props {
    commands: readonly Command[];
    extra?: CommandGroup;
    searchChoices?: boolean;
    onmove?: (event: KeyboardEvent) => boolean;
    trigger: Snippet<[TriggerProps]>;
    /** Where the focus goes after a command. */
    after?: "trigger" | "none";
    /** The main menu of the page is wider. */
    isMain?: boolean;
    wrap?: boolean;
    /** Without its commands, the menu opens as soon as they are there. */
    isReady?: boolean;
    onopen?: () => void;
  }

  let {
    commands,
    extra,
    searchChoices = false,
    onmove,
    trigger,
    after = "trigger",
    isMain = false,
    wrap = false,
    isReady = true,
    onopen,
  }: Props = $props();

  const paged = $derived(
    searchChoices && commands.length + (extra?.commands.length ?? 0) > PAGE_SIZE,
  );
  const small = $derived(extra ? grouped(commands, extra.commands) : commands);
  let search: ReturnType<typeof createTypeahead> | undefined;
  let unmatched = false;
  const controller = $derived(searchChoices ? createMenuController() : undefined);
  let edge: "first" | "last" | undefined;
  let pending = $state<string>();
  let isWanted = $state(false);
  let opening = $state(0);
  const isOpen = $derived(isWanted && isReady);
  const isWaiting = $derived(searchChoices && isWanted && !isReady);

  /** Only a command can move the focus itself. Escape gives it back to the trigger. */
  let isChosen = $state(false);

  function open(next: boolean) {
    isWanted = next;
    if (!next) return;
    opening++;
    isChosen = false;
    edge = undefined;
    pending = undefined;
    search = undefined;
    unmatched = false;
    onopen?.();
  }

  function consume(event: Event) {
    event.preventDefault();
    event.stopPropagation();
  }

  // A keyboard trigger normally asks the SDK to focus item one after mount.
  // That would replace a match typed while the worker was finding the choices.
  export function openChoices(at: "first" | "last" | "none" = "first") {
    void controller?.open({ focus: "none" });
    edge = at === "none" ? undefined : at;
  }

  function openByKey(event: KeyboardEvent) {
    const { target } = event;
    if (!controller || !(target instanceof HTMLElement) || !target.matches("[aria-haspopup=menu]"))
      return;
    const at = choiceEdge(event, onmove);
    if (at) openChoices(at);
  }

  /** The user went on without the menu. */
  function leave() {
    if (!isReady) isWanted = false;
  }

  function findChoice(menu: HTMLElement, keys: string) {
    const items = Array.from(menu.querySelectorAll<HTMLElement>("[role=menuitem]"));
    const names = small.map((item) => item.typeahead ?? "");
    let match = search ? items.findIndex((item) => item === document.activeElement) : -1;
    search ??= createTypeahead();
    for (const key of keys) match = search(key, names, match);
    unmatched = match < 0;
    (items[match] ?? menu).focus({ preventScroll: unmatched });
  }

  // The SDK defers focus after a pointer press until the next frame. Page shortcuts are live until then.
  function focusMenu(menu: HTMLElement) {
    queueMicrotask(() => {
      if (!isOpen || !menu.isConnected) return;
      if (menu.contains(document.activeElement)) return;
      if (paged) menu.scrollTop = 0;
      menu.focus({ preventScroll: true });
      if (pending !== undefined) {
        if (paged) menu.querySelector("input")?.focus();
        else findChoice(menu, pending);
      } else if (edge) {
        const items = menu.querySelectorAll<HTMLElement>("[role=menuitem]");
        items[edge === "first" ? 0 : items.length - 1]?.focus();
      }
    });
  }

  // The menu opens on pointerdown. The following mousedown would refocus the trigger.
  function keepFocus(event: MouseEvent) {
    if (
      event.button === 0 &&
      event.target instanceof Element &&
      event.target.closest("[aria-haspopup=menu]")
    )
      event.preventDefault();
  }

  function keydown(event: KeyboardEvent) {
    if (event.isComposing) return;
    const { target, key } = event;
    if (!(target instanceof HTMLElement)) return;
    const menu = target.closest<HTMLElement>("[role=menu]");
    if (!menu) {
      if (key === "Escape") isWanted = false;
      else if (isWaiting && target.matches("[aria-haspopup=menu]")) {
        if (key === "Backspace") pending = pending?.slice(0, -1);
        else if (key === "/" && pending === undefined) pending = "";
        else if (isTypeaheadKey(event) && key !== " ") pending = (pending ?? "") + key;
        else if (!["Enter", " ", "ArrowUp", "ArrowDown"].includes(key)) return;
      } else return;
    } else if (searchChoices && !paged) {
      if (key === "Enter" || key === " ") {
        if (!unmatched) return;
      } else if (isTypeaheadKey(event)) {
        if (key === "/" && !search?.active()) {
          unmatched = true;
          menu.focus({ preventScroll: true });
        } else findChoice(menu, key);
      } else {
        if (["ArrowDown", "ArrowUp", "Home", "End"].includes(key)) {
          search?.reset();
          unmatched = false;
        }
        return;
      }
    } else return;
    consume(event);
  }

  function choose(onselect: Command["onselect"]) {
    isChosen = true;
    void onselect();
  }

  /** The letters that surely have room. A longer name shows in full at the pointer. */
  const ROOM = 20;
</script>

{#snippet items(list: readonly Command[])}
  {#each list as { value, label, typeahead, key, disabled, startsGroup, onselect }, index (index)}
    {#if index && startsGroup}<MenuSeparator />{/if}
    <MenuItem
      {value}
      label={searchChoices ? (typeahead ?? "") : typeahead}
      {disabled}
      onSelect={() => choose(onselect)}
    >
      <span class="label" title={label.length > ROOM ? label : undefined}>
        {label}
      </span>
      {#if key}<kbd>{key}</kbd>{/if}
    </MenuItem>
  {/each}
{/snippet}

<svelte:window onkeydowncapture={isWanted ? keydown : undefined} />

<span
  role="presentation"
  class={["menu", { main: isMain, wrap, paged }]}
  onkeydowncapture={searchChoices && !isWanted ? openByKey : undefined}
  onpointerdowncapture={isWaiting ? consume : undefined}
  onclickcapture={isWaiting ? consume : undefined}
  onmousedown={isOpen ? keepFocus : undefined}
  onfocusout={leave}
>
  <Menu {controller} presentation="popover" bind:open={() => isOpen, open}>
    <MenuTrigger render={trigger} />
    <MenuContent
      {@attach isOpen ? focusMenu : undefined}
      align="start"
      sideOffset={isMain ? 8 : 0}
      finalFocus={isChosen ? after : "trigger"}
    >
      {#if paged}
        {#key opening}
          <CommandPages initialQuery={pending ?? ""} {commands} {extra} {items} />
        {/key}
      {:else}
        {@render items(small)}
      {/if}
    </MenuContent>
  </Menu>
</span>

<style>
  .menu {
    --menu-width: 242px;
    --menu-pad: 5px;
    --menu-item-pad: 16px;
    display: contents;
  }
  .main {
    --menu-width: 270px;
    --menu-pad: 6px;
    --menu-item-pad: 18px;
  }
  .menu :global([role="menu"]) {
    width: var(--menu-width);
    max-height: var(--available-height);
    overflow: hidden auto;
    scrollbar-width: none;
    padding: var(--menu-pad) 0;
    border: 1px solid var(--line);
    background: var(--pad);
    color: var(--fg);
    font-size: 15px;
  }
  .paged :global([role="menu"]) {
    height: 60dvh;
  }
  .menu :global([role="menuitem"]) {
    display: flex;
    justify-content: space-between;
    height: 44px;
    padding: 0 var(--menu-item-pad);
    cursor: pointer;
    line-height: 44px;
    text-align: left;
    white-space: nowrap;
  }
  .wrap :global([role="menuitem"]) {
    flex-wrap: wrap;
    align-items: center;
    min-height: 44px;
    height: auto;
    padding-block: 10px;
    line-height: 20px;
    white-space: normal;
  }
  .wrap .label {
    overflow-wrap: anywhere;
  }
  .wrap kbd {
    max-width: 100%;
    overflow-wrap: anywhere;
    text-align: right;
    margin-left: auto;
    padding-left: 8px;
  }
  .menu :global([role="menuitem"]:is(:hover, :focus)) {
    background: var(--track);
    color: var(--focus);
    outline: none;
  }
  .menu :global([role="menuitem"][aria-disabled="true"]) {
    color: var(--fg);
    cursor: default;
    opacity: 0.46;
  }
  .menu :global([role="separator"]) {
    height: 1px;
    margin: 4px 0;
    background: var(--line);
  }
  .label {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  kbd {
    flex: none;
    margin-left: 8px;
    color: var(--quiet);
    font: inherit;
  }
</style>
