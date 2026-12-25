<script lang="ts">
  import CommandMenu, { type Command } from "#lib/ui/command-menu.svelte";
  import type { Session } from "./session.svelte.ts";
  import type { Workbench } from "./workbench.svelte.ts";

  interface Props {
    workbench: Workbench;
    session: Session;
  }

  let { workbench, session }: Props = $props();

  const { name, edited, canRedo, savesTo } = $derived(session.view);
  const commands = $derived.by((): readonly Command[] => [
    { value: "open", label: "Open…", onselect: () => workbench.pick() },
    { value: "recent", label: "Recent", onselect: () => workbench.close() },
    { value: "paste", label: "Paste…", onselect: () => workbench.paste() },
    { value: "new", label: "New", onselect: () => workbench.create() },
    ...(savesTo === "download"
      ? []
      : [
          {
            value: "save-as",
            label: "Save as…",
            disabled: !session.files.canSave,
            onselect: () => session.files.saveElsewhere(),
          },
        ]),
    {
      value: "register",
      label: "+ Register",
      key: "N",
      disabled: !session.canEdit || !session.sheet,
      onselect: () => session.askRegister(),
    },
    {
      value: "compare",
      label: "Compare with…",
      disabled: !session.sheet,
      onselect: () => session.compareWith(),
    },
    {
      value: "theme",
      label: workbench.isDark ? "Light" : "Dark",
      startsGroup: true,
      onselect: () => workbench.toggleTheme(),
    },
    {
      value: "type",
      label: workbench.proportional ? "Monospaced source" : "Proportional source",
      onselect: () => workbench.toggleFont(),
    },
    {
      value: "redo",
      label: "Redo",
      key: "Ctrl Y",
      disabled: !canRedo,
      onselect: () => session.document.redo(),
    },
  ]);
</script>

<div class="file">
  <CommandMenu {commands} isMain>
    {#snippet trigger({ props })}
      <button {...props} aria-label={edited ? `${name}, unsaved` : name}>
        <span class="name">{name}</span>
        <span class="fold" aria-hidden="true">⌄</span>
        <span class="dot" aria-hidden="true">{edited ? "•" : ""}</span>
      </button>
    {/snippet}
  </CommandMenu>
</div>

<style>
  .file {
    min-width: 0;
  }
  button {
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
  @media (width < 720px) {
    button {
      font-size: 16px;
    }
  }
</style>
