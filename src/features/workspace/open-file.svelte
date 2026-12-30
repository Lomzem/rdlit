<script lang="ts">
  import { ChangesScreen } from "#features/changes";
  import { FindBox, RegisterMap } from "#features/map";
  import { ComparisonPanel, FileStrip } from "#features/files";
  import { FormatPanel } from "#features/format";
  import FileMenu from "./file-menu.svelte";
  import { handlerOf, keyNames, shortcutsOf, type Shortcut } from "./keys.ts";
  import KeysScreen from "./keys-screen.svelte";
  import LeaveGuard from "./leave-guard.svelte";
  import Notice from "./notice.svelte";
  import type { Session } from "./session.svelte.ts";
  import SourcePane from "./source-pane.svelte";
  import type { Workbench } from "./workbench.svelte.ts";

  interface Props {
    workbench: Workbench;
    session: Session;
  }

  let { workbench, session }: Props = $props();

  const map = $derived(session.map);
  const changes = $derived(session.changes);
  const showsSource = $derived(session.source !== "closed");
  const tools = $derived(session.tools);
  const shortcuts = $derived(shortcutsOf(session));
  const keydown = $derived(handlerOf(shortcuts, session));

  function stepFromMenu(event: KeyboardEvent) {
    if (
      event.altKey &&
      event.shiftKey &&
      (event.key === "ArrowUp" || event.key === "ArrowDown") &&
      event.target instanceof HTMLButtonElement &&
      event.target.matches("[data-register-editor] [aria-haspopup=menu][aria-expanded=false]")
    ) {
      keydown(event);
      event.stopPropagation();
    }
  }

  const place = $derived.by(() => {
    if (changes.isOpen) return "Changes";
    if (showsSource) return "Source";
    return session.open ? "Fields" : "Map";
  });

  const shownStrips = $derived(session.hasPanel ? session.panelStrips : session.strips);

  function paste(event: ClipboardEvent) {
    if (
      event.defaultPrevented ||
      showsSource ||
      changes.isOpen ||
      session.isCovered ||
      session.arranging.isAsking ||
      !session.canEdit ||
      session.document.length() !== 0 ||
      event.target instanceof HTMLInputElement
    )
      return;
    const text = event.clipboardData?.getData("text/plain");
    if (text?.trim() && session.document.edit([{ from: 0, to: 0, insert: text }]))
      event.preventDefault();
  }

  function titleOf(shortcut: Shortcut) {
    return `${shortcut.label} · ${keyNames(shortcut)[0]}`;
  }

  /** The register, field or Find box keeps the focus, so that closing the source gives it back. */
  function keepFocus(event: PointerEvent) {
    event.preventDefault();
  }

  function focusNew(main: HTMLElement) {
    if (!workbench.focusNew || session.progress === "reading") return;
    workbench.focusNew = false;
    if (document.activeElement === document.body && !showsSource && !session.isCovered)
      main.querySelector<HTMLElement>("#add-register")?.focus();
  }
</script>

<svelte:window
  onresize={() => session.resize(innerWidth, innerHeight)}
  onkeydown={keydown}
  onpaste={paste}
  onfocus={() => {
    session.files.look();
    changes.refresh();
  }}
/>
{#if session.hasUnsaved}<LeaveGuard />{/if}
<svelte:document
  onvisibilitychange={() => {
    session.takeFree();
    if (!document.hidden) session.files.look();
  }}
/>

<header>
  <FileMenu {workbench} {session} {shortcuts} />
  <FindBox
    {map}
    bind:input={session.find}
    onenter={() => (tools.isShowingKeys = false)}
    onsearch={() => session.beginSearch()}
    onleave={() => session.endSearch()}
  />
  <button
    class="keys"
    title={titleOf(shortcuts.keys)}
    aria-label="Shortcut keys"
    aria-keyshortcuts={keyNames(shortcuts.keys)[0]}
    aria-expanded={tools.isShowingKeys}
    onpointerdown={keepFocus}
    onclick={() => tools.toggleKeys()}
  >
    <kbd aria-hidden="true">{keyNames(shortcuts.keys)[0]}</kbd> <span>Keys</span>
  </button>
  <div class="actions">
    <button
      class="next"
      title={titleOf(shortcuts.nextBreak)}
      aria-label="Next break"
      hidden={!changes.isOpen || changes.screen === "versions"}
      disabled={!changes.canGoToBreak}
      onpointerdown={keepFocus}
      onclick={() => session.run(() => changes.nextBreak())}
    >
      Next<span class="more">&nbsp;break</span>
    </button>
    <button
      class={["source", { broken: session.isBroken }]}
      title={titleOf(shortcuts.source)}
      aria-label="Full source"
      aria-pressed={showsSource}
      onpointerdown={keepFocus}
      onclick={() => session.run(() => session.toggleSource())}
    >
      <svg viewBox="0 0 24 24"><path d="m7 6-6 6 6 6m10-12 6 6-6 6M14 3l-4 18" /></svg><span
        class="more"
      >
        Source
      </span>
    </button>
    <button
      title={titleOf(shortcuts.undo)}
      aria-label="Undo"
      disabled={!session.canUndo}
      onpointerdown={keepFocus}
      onclick={() => session.run(() => session.undo())}
    >
      <svg viewBox="0 0 24 24"><path d="M9 5 3 11l6 6M4 11h10q7 0 7 8" /></svg>
    </button>
    <button
      class="changes"
      id="changes"
      title={titleOf(shortcuts.changes)}
      aria-pressed={changes.isOpen}
      onclick={() => session.run(() => session.toggleChanges())}
    >
      Changes
    </button>
    <button
      class="save"
      aria-label={session.files.verb}
      title={titleOf(shortcuts.save)}
      aria-keyshortcuts="Control+S"
      disabled={!session.files.canSave}
      onpointerdown={keepFocus}
      onclick={() => session.run(() => session.files.save())}
    >
      {#if session.files.verb === "Download"}
        <svg class="download" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4" />
        </svg>
      {/if}
      <span>{session.files.verb}</span>
    </button>
  </div>
</header>
<main tabindex="-1" {@attach focusNew} onkeydowncapture={stepFromMenu}>
  <div class="contents" inert={tools.isShowingKeys}>
    {#if changes.isOpen}
      <ChangesScreen {changes} level={session.strips.length} />
    {:else}
      <RegisterMap {map} reading={session.progress === "reading"} />
    {/if}
    {#if showsSource}<SourcePane {session} />{/if}
    {#if session.files.comparison}
      <ComparisonPanel
        comparison={session.files.comparison}
        name={session.view.name}
        {map}
        ownerAt={(position) => session.ownerAt(position)}
        onapply={() => session.files.applyComparison()}
        onclose={() => session.files.closeComparison()}
      />
    {:else if tools.formatting}
      <FormatPanel
        formatting={tools.formatting}
        {map}
        onapply={() => tools.applyFormat()}
        onclose={() => tools.close()}
      />
    {/if}
    {#each shownStrips as strip, level (strip)}
      {#if strip === "problem"}
        <Notice {session} {shortcuts} {level} />
      {:else if strip === "file" && session.files.fact}
        <FileStrip
          fact={session.files.fact}
          flash={session.files.refusals}
          {level}
          onact={(act) => session.files.act(act)}
        />
      {:else if session.files.answer}
        <FileStrip
          fact={session.files.answer}
          {level}
          onact={(act) => session.files.act(act)}
          onclose={() => session.files.closeAnswer()}
        />
      {/if}
    {/each}
  </div>
  {#if tools.isShowingKeys}
    <KeysScreen {shortcuts} current={place} width={map.width} onclose={() => tools.close()} />
  {/if}
</main>

<style>
  header {
    display: grid;
    grid-template-columns: var(--name) minmax(0, 1fr) auto auto;
    align-items: center;
    height: var(--header);
    margin: 0 var(--edge) 0 var(--inset);
    border-bottom: 1px solid var(--line);
  }
  main {
    position: relative;
    height: calc(100dvh - var(--header));
  }
  .contents:has(> :global(.map.detail.closed)) {
    --strip-end: var(--inset);
  }
  .keys {
    display: flex;
    gap: 6px;
    align-items: center;
    justify-content: center;
    width: 68px;
    height: 42px;
    color: var(--quiet);
  }
  .keys:hover {
    background: var(--hover);
  }
  kbd {
    width: 18px;
    font: 13px/18px var(--font-source);
    text-align: center;
  }
  .actions {
    display: flex;
    gap: 6px;
    align-items: center;
  }
  .actions button {
    display: grid;
    width: 42px;
    height: 42px;
    place-items: center;
  }
  @media (width >= 720px) {
    .actions .source {
      display: flex;
      gap: 7px;
      justify-content: center;
      width: 90px;
    }
  }
  .actions button:enabled:hover:not(.save) {
    background: var(--hover);
  }
  .actions .next {
    display: flex;
    justify-content: center;
    width: 86px;
    color: var(--bad);
    font-size: 14px;
  }
  .actions .next[hidden] {
    display: none;
  }
  .actions .next:disabled {
    color: inherit;
  }
  .actions .changes {
    width: 76px;
    font-size: 15px;
  }
  .download {
    display: none;
  }
  .actions .save {
    display: block;
    width: auto;
    margin-left: 10px;
    height: 34px;
    padding-inline: 16px;
    background: var(--fg);
    color: var(--bg);
    font-size: 15px;
    font-weight: 600;
    outline-color: var(--bg);
    outline-offset: -4px;
  }
  .actions .save:enabled:hover {
    background: var(--focus);
    color: var(--focus-ink);
  }
  svg {
    width: 20px;
    height: 20px;
    fill: none;
    stroke: currentcolor;
    stroke-linecap: round;
    stroke-linejoin: round;
    stroke-width: 1.7;
  }
  .keys[aria-expanded="true"],
  .changes[aria-pressed="true"],
  .source[aria-pressed="true"] {
    box-shadow: inset 0 -2px var(--focus);
    color: var(--focus);
  }
  .source.broken {
    color: var(--bad);
  }
  .source.broken[aria-pressed="true"] {
    box-shadow: inset 0 -2px var(--bad);
  }
  @media (width <= 960px) {
    header {
      grid-template-columns: minmax(0, 1fr) minmax(96px, 1.15fr) auto auto;
    }
    .actions {
      gap: 0;
    }
    .actions .save {
      padding-inline: 6px;
    }
  }
  @media (width < 720px) {
    header {
      grid-template-columns: minmax(0, 1fr) auto;
      grid-template-rows: 44px 44px;
      margin-right: var(--inset);
      --keys-width: 68px;
    }
    header > :global(.find) {
      grid-row: 2;
      grid-column: 1 / -1;
      max-width: calc(100% - var(--keys-width) - var(--after-keys, 0px));
    }
    .keys {
      grid-row: 2;
      grid-column: 1 / -1;
      justify-self: end;
      width: var(--keys-width);
      height: 44px;
      margin-right: var(--after-keys, 0px);
    }
    .actions button {
      width: 38px;
      height: 44px;
    }
    .actions .next {
      width: 40px;
    }
    .actions .changes {
      width: 67px;
      font-size: 14px;
    }
    .actions .save {
      margin-left: 6px;
      font-size: 14px;
    }
    .more {
      display: none;
    }
  }
  @media (width < 440px) {
    header:has(.next:not([hidden])) {
      --after-keys: 50px;
    }
    .actions .next {
      position: absolute;
      top: 44px;
      right: var(--inset);
    }
  }
  @media (width < 380px) {
    header {
      --keys-width: 34px;
    }
    .keys span {
      display: none;
    }
    .keys kbd {
      font-size: 16px;
    }
    .actions .save:has(.download) {
      display: grid;
      width: 38px;
      margin-left: 0;
    }
    .download {
      display: block;
    }
    .download + span {
      display: none;
    }
  }
</style>
