<script lang="ts">
  import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from "@ui-sdk/svelte/menu";
  import type { Session } from "./session.svelte.ts";
  import type { Workbench } from "./workbench.svelte.ts";

  interface Props {
    workbench: Workbench;
    session: Session;
  }

  let { workbench, session }: Props = $props();

  const { name, edited, canRedo } = $derived(session.view);
</script>

<div class="file">
  <Menu presentation="popover">
    <MenuTrigger aria-label={edited ? `${name}, unsaved` : name}>
      <span class="name">{name}</span>
      <span class="fold" aria-hidden="true">⌄</span>
      <span class="dot" aria-hidden="true">{edited ? "•" : ""}</span>
    </MenuTrigger>
    <MenuContent align="start" sideOffset={8}>
      <MenuItem value="open" onSelect={() => workbench.pick()}>Open…</MenuItem>
      <MenuItem value="recent" onSelect={() => workbench.close()}>Recent</MenuItem>
      <MenuItem value="paste" onSelect={() => workbench.paste()}>Paste…</MenuItem>
      <MenuItem value="new" onSelect={() => workbench.create()}>New</MenuItem>
      {#if session.view.savesTo !== "download"}
        <MenuItem
          value="save-as"
          disabled={!session.files.canSave}
          onSelect={() => session.files.saveElsewhere()}
        >
          Save as…
        </MenuItem>
      {/if}
      <MenuSeparator />
      <MenuItem value="theme" onSelect={() => workbench.toggleTheme()}>
        {workbench.isDark ? "Light" : "Dark"}
      </MenuItem>
      <MenuItem value="type" onSelect={() => (workbench.proportional = !workbench.proportional)}>
        {workbench.proportional ? "Monospaced source" : "Proportional source"}
      </MenuItem>
      <MenuItem value="redo" disabled={!canRedo} onSelect={() => session.document.redo()}>
        Redo <kbd>Ctrl Y</kbd>
      </MenuItem>
    </MenuContent>
  </Menu>
</div>

<style>
  .file {
    min-width: 0;
  }
  .file > :global(button) {
    display: flex;
    gap: 5px;
    align-items: baseline;
    max-width: 100%;
    height: 44px;
    line-height: 44px;
    font-size: 18px;
    font-weight: 500;
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .fold {
    margin-left: 5px;
    color: var(--quiet);
  }
  .dot {
    width: 8px;
    color: var(--focus);
  }
  .file :global([role="menu"]) {
    width: 270px;
    padding: 0;
    border: 1px solid var(--line);
    background: var(--pad);
    color: var(--fg);
  }
  .file :global([role="menuitem"]) {
    height: 44px;
    padding: 0 18px;
    cursor: pointer;
    line-height: 44px;
  }
  .file :global([role="menuitem"]:is(:hover, :focus)) {
    background: var(--hover);
    color: var(--focus);
    outline: none;
  }
  .file :global([role="menuitem"][aria-disabled="true"]) {
    color: var(--fg);
    cursor: default;
    opacity: 0.46;
  }
  .file :global([role="separator"]) {
    height: 1px;
    margin: 4px 0;
    background: var(--line);
  }
  kbd {
    float: right;
    color: var(--quiet);
    font: inherit;
  }
  @media (width < 720px) {
    .file > :global(button) {
      font-size: 16px;
    }
  }
</style>
