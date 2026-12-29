<script lang="ts" module>
  export type { Command } from "./commands.ts";
</script>

<script lang="ts">
  import CommandPages, { PAGE_SIZE } from "./command-pages.svelte";
  import { grouped, type CommandGroup, type Command } from "./commands.ts";
  import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/svelte/menu";
  import type { ComponentProps, Snippet } from "svelte";

  type TriggerProps = Parameters<NonNullable<ComponentProps<typeof MenuTrigger>["render"]>>[0];

  interface Props {
    commands: readonly Command[];
    extra?: CommandGroup;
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
    trigger,
    after = "trigger",
    isMain = false,
    wrap = false,
    isReady = true,
    onopen,
  }: Props = $props();

  let isWanted = $state(false);
  const isOpen = $derived(isWanted && isReady);

  /** Only a command can move the focus itself. Escape gives it back to the trigger. */
  let isChosen = $state(false);

  function open(next: boolean) {
    isWanted = next;
    if (!next) return;
    isChosen = false;
    onopen?.();
  }

  /** The user went on without the menu. */
  function leave() {
    if (!isReady) isWanted = false;
  }

  function cancel(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    // The menu takes focus after it renders. Until then Escape still belongs to it.
    if (event.target instanceof Element && event.target.closest("[role=menu]")) return;
    isWanted = false;
    event.preventDefault();
    event.stopPropagation();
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
    <MenuItem {value} label={typeahead} {disabled} onSelect={() => choose(onselect)}>
      <span class="label" title={label.length > ROOM ? label : undefined}>
        {label}
      </span>
      {#if key}<kbd>{key}</kbd>{/if}
    </MenuItem>
  {/each}
{/snippet}

<svelte:window onkeydowncapture={isWanted ? cancel : undefined} />

<span class={["menu", { main: isMain, wrap }]} onfocusout={leave}>
  <Menu presentation="popover" bind:open={() => isOpen, open}>
    <MenuTrigger render={trigger} />
    <MenuContent
      align="start"
      sideOffset={isMain ? 8 : 0}
      finalFocus={isChosen ? after : "trigger"}
    >
      {#if
        commands.length + (extra?.commands.length ?? 0) > PAGE_SIZE &&
        (extra || commands.some((item) => item.typeahead))
      }
        <CommandPages {commands} {extra} {items} />
      {:else}
        {@render items(extra ? grouped(commands, extra.commands) : commands)}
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
