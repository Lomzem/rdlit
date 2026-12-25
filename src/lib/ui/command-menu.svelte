<script lang="ts" module>
  export interface Command {
    readonly value: string;
    readonly label: string;
    readonly key?: string;
    readonly disabled?: boolean;
    /** Whether a line stands above it. */
    readonly startsGroup?: boolean;
    readonly onselect: () => unknown;
  }
</script>

<script lang="ts">
  import {
    Menu,
    MenuContent,
    MenuItem,
    MenuSeparator,
    MenuTrigger,
    type MenuTriggerState,
  } from "@ui-sdk/svelte/menu";
  import type { ComponentProps, Snippet } from "svelte";

  type TriggerProps = Parameters<NonNullable<ComponentProps<typeof MenuTrigger>["render"]>>[0];

  interface Props {
    commands: readonly Command[];
    trigger: Snippet<[TriggerProps]>;
    /** Where the focus goes after a command. */
    after?: "trigger" | "none";
    /** The main menu of the page is wider. */
    isMain?: boolean;
  }

  let { commands, trigger, after = "trigger", isMain = false }: Props = $props();
</script>

<span class={["menu", { main: isMain }]}>
  <Menu presentation="popover">
    <MenuTrigger render={trigger} />
    <MenuContent align="start" sideOffset={isMain ? 8 : 0} finalFocus={after}>
      {#each commands as { value, label, key, disabled, startsGroup, onselect }, index (index)}
        {#if startsGroup}<MenuSeparator />{/if}
        <MenuItem {value} {disabled} onSelect={() => void onselect()}>
          {label}{#if key}<kbd>{key}</kbd>{/if}
        </MenuItem>
      {/each}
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
    height: 44px;
    padding: 0 var(--menu-item-pad);
    cursor: pointer;
    line-height: 44px;
    text-align: left;
    white-space: nowrap;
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
  kbd {
    float: right;
    color: var(--quiet);
    font: inherit;
  }
</style>
