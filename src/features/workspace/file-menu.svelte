<script lang="ts">
  import CommandMenu, { type Command } from "#lib/ui/command-menu.svelte";
  import CommandPalette from "./command-palette.svelte";
  import { keyNames, placesOf, type Shortcut, type Shortcuts } from "./keys.ts";
  import type { Session } from "./session.svelte.ts";
  import type { Workbench } from "./workbench.svelte.ts";

  interface Props {
    workbench: Workbench;
    session: Session;
    shortcuts: Shortcuts;
  }

  let { workbench, session, shortcuts }: Props = $props();

  const { name, edited, canRedo, savesTo, access } = $derived(session.view);
  const { files, map, tools } = $derived(session);

  let triggerButton: HTMLButtonElement;

  const shared = $derived.by((): readonly Command[] => [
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
    {
      value: "theme",
      label: workbench.isDark ? "Light" : "Dark",
      startsGroup: true,
      onselect: () => workbench.toggleTheme(),
    },
  ]);

  const menu = $derived.by((): readonly Command[] => [
    ...shared.map((command) => ({ ...command, onselect: () => session.run(command.onselect) })),
    {
      value: "commands",
      label: shortcuts.commands.label,
      key: keyNames(shortcuts.commands)[0],
      onselect: () => {
        triggerButton.focus({ preventScroll: true });
        tools.toggleCommands();
      },
    },
  ]);

  const commands = $derived.by((): readonly Command[] => [
    ...shared,
    { value: "open", label: "Open…", onselect: () => workbench.pick() },
    { value: "recent", label: "Recent · Close file", onselect: () => workbench.close() },
    { value: "paste", label: "Paste…", onselect: () => workbench.paste() },
    { value: "new", label: "New", onselect: () => workbench.create() },
    {
      value: "addRegister",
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
      key: keyNames(shortcuts.format)[0],
      disabled: access !== "write" || tools.isBusy || tools.formatting !== undefined,
      onselect: () => tools.format(),
    },
    {
      value: "redo",
      label: "Redo",
      key: keyNames(shortcuts.redo)[0],
      disabled: !canRedo || session.editing.hasDraft,
      onselect: () => session.redo(),
    },
    {
      value: "keys",
      label: "Keys",
      key: keyNames(shortcuts.keys)[0],
      onselect: () => tools.toggleKeys(),
    },
  ]);
  const searchable = $derived.by(() => {
    const places = placesOf("page", {
      asked: session.arranging.hasQuestion,
      covered: session.isCovered,
      changes: session.changes.screen,
    });
    const available = commands.filter((item) => !item.disabled);
    if (
      places.includes("map") &&
      session.source !== "below" &&
      map.rows?.length &&
      !map.searching
    ) {
      if (map.hasCollapsed)
        available.push({ value: "expand", label: "Expand all", onselect: () => map.expandAll() });
      if (map.hasExpanded)
        available.push({
          value: "collapse",
          label: "Collapse all",
          onselect: () => map.collapseAll(),
        });
      if (map.canArrange)
        available.push({
          value: "group",
          label: "Group registers",
          onselect: () => map.beginGroup(),
        });
      if (session.open && map.canJump("name"))
        available.push({
          value: "editGroup",
          label: "Edit group",
          onselect: () => map.editFolder(),
        });
      if (map.canJump("bitRange"))
        available.push({
          value: "bitRange",
          label: shortcuts.bitRange.label,
          key: keyNames(shortcuts.bitRange)[0],
          onselect: () => map.jump("bitRange"),
        });
    }
    const entries: [string, Shortcut][] = Object.entries(shortcuts);
    for (const [value, shortcut] of entries) {
      if (commands.some((item) => item.value === value)) continue;
      const { at, label, keys, when } = shortcut;
      const switchesView = shortcut === shortcuts.source || shortcut === shortcuts.map;
      if (at !== "map" && at !== "page" && !switchesView) continue;
      if (!places.includes(at) || when?.() === false) continue;
      const [run, other] = Object.values(keys);
      if (!run || other) continue;
      available.push({
        value,
        label,
        key: keyNames(shortcut)[0],
        onselect: run,
      });
    }
    return available.map((item) => ({
      ...item,
      typeahead: item.value === "theme" ? "theme" : item.label,
    }));
  });

  async function select(value: string) {
    const { editing, selected } = session;
    const keepsBits =
      value === "bitRange" && editing.box?.key === "bits" && editing.box.field === selected?.field;
    if (!keepsBits && editing.hasDraft && !(await editing.settleDraft())) return;
    const command = searchable.find((item) => item.value === value);
    if (!command) return;
    if (value === "keys") await command.onselect();
    else await session.run(command.onselect);
  }
</script>

<div class="file" data-keeps-draft>
  <button
    class="close"
    aria-label="Close file"
    title="Close file"
    onpointerdown={(event) => event.preventDefault()}
    onclick={() => workbench.close()}
  >
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12H4m7-7-7 7 7 7" /></svg>
    <span>Close</span>
  </button>
  <CommandMenu commands={menu} isMain>
    {#snippet trigger({ props })}
      <button
        {...props}
        bind:this={triggerButton}
        class="filename"
        title={name}
        aria-label={edited ? `${name}, unsaved` : name}
      >
        <span class="name">{name}</span>
        {#if edited}<span class="dot" aria-hidden="true">•</span>{/if}
        <span class="fold" aria-hidden="true">⌄</span>
      </button>
    {/snippet}
  </CommandMenu>
</div>

{#if tools.isShowingCommands}
  <CommandPalette
    commands={searchable}
    toggle={shortcuts.commands}
    onclose={() => (tools.isShowingCommands = false)}
    onselect={select}
  />
{/if}

<style>
  .file {
    display: flex;
    align-items: center;
    gap: 14px;
    min-width: 0;
    padding-right: 12px;
  }
  button {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 44px;
  }
  .close {
    flex: none;
    color: var(--quiet);
    font-size: 14px;
  }
  svg {
    width: 16px;
    height: 16px;
    fill: none;
    stroke: currentcolor;
    stroke-width: 1.7;
    stroke-linecap: round;
    stroke-linejoin: round;
  }
  .filename {
    min-width: 0;
    font-size: 18px;
    font-weight: 600;
    letter-spacing: -0.02em;
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .fold {
    color: var(--quiet);
  }
  button:hover,
  button:hover .fold,
  .dot {
    color: var(--focus);
  }
  @media (width < 960px) {
    .file {
      gap: 4px;
      padding-right: 0;
    }
    .close {
      width: 34px;
      justify-content: center;
    }
    .close span {
      display: none;
    }
    .filename {
      gap: 4px;
      font-size: 14px;
    }
  }
</style>
