<script lang="ts">
  import CommandMenu, { type Command } from "#lib/ui/command-menu.svelte";
  import { keyNames, type Shortcuts } from "./keys.ts";
  import type { Session } from "./session.svelte.ts";
  import type { Workbench } from "./workbench.svelte.ts";

  interface Props {
    workbench: Workbench;
    session: Session;
    shortcuts: Shortcuts;
  }

  let { workbench, session, shortcuts }: Props = $props();

  const { name, edited, canRedo, savesTo, access } = $derived(session.view);
  const { files, tools } = $derived(session);

  const fileCommands = $derived.by((): readonly Command[] => [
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
            disabled: !files.canSave,
            onselect: () => files.saveElsewhere(),
          },
        ]),
    {
      value: "register",
      label: "+ Register",
      key: keyNames(shortcuts.addRegister)[0],
      disabled: !session.canEdit || !session.sheet || session.arranging.hasQuestion,
      onselect: () => session.askRegister(),
    },
    {
      value: "compare",
      label: "Compare with…",
      disabled: !session.sheet,
      onselect: () => session.compareWith(),
    },
    {
      value: "format",
      label: "Format…",
      disabled: access !== "write" || tools.isBusy,
      onselect: () => tools.format(),
    },
  ]);
  const exportCommands = $derived.by((): readonly Command[] => [
    {
      value: "rdl",
      label: "Export SystemRDL",
      startsGroup: true,
      disabled: tools.isBusy,
      onselect: () => tools.export("rdl"),
    },
    {
      value: "json",
      label: "Export JSON",
      disabled: tools.isBusy,
      onselect: () => tools.export("json"),
    },
    {
      value: "csv",
      label: "Export CSV",
      disabled: tools.isBusy,
      onselect: () => tools.export("csv"),
    },
  ]);
  const pageCommands = $derived.by((): readonly Command[] => [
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
      key: keyNames(shortcuts.redo)[0],
      disabled: !canRedo,
      onselect: () => session.document.redo(),
    },
    {
      value: "keys",
      label: "Keys",
      key: keyNames(shortcuts.keys)[0],
      onselect: () => tools.toggleKeys(),
    },
  ]);
  const commands = $derived(
    [...fileCommands, ...exportCommands, ...pageCommands].map((command) =>
      command.value === "keys"
        ? command
        : { ...command, onselect: () => session.run(command.onselect) },
    ),
  );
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
