<script lang="ts">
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
  const showsSource = $derived(session.source !== "closed");
  const tools = $derived(session.tools);
  const shortcuts = $derived(shortcutsOf(session));
  const keydown = $derived(handlerOf(shortcuts, session));
  const place = $derived.by(() => {
    if (showsSource) return "Source";
    return session.open ? "Fields" : "Map";
  });
  /** How many strips cover the end of the page, with the one of the map. */
  const strips = $derived(map.stripCount);

  const shownStrips = $derived(session.hasPanel ? session.panelStrips : session.strips);

  function titleOf(shortcut: Shortcut) {
    return `${shortcut.label} · ${keyNames(shortcut)[0]}`;
  }

  /** The register, field or Find box keeps the focus, so that closing the source gives it back. */
  function keepFocus(event: PointerEvent) {
    event.preventDefault();
  }
</script>

<svelte:window onkeydown={keydown} onfocus={() => session.files.look()} />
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
  <div class="actions">
    <button
      class={["source", { broken: session.isBroken }]}
      title={titleOf(shortcuts.source)}
      aria-label="Full source"
      aria-pressed={showsSource}
      onpointerdown={keepFocus}
      onclick={() => session.run(() => session.toggleSource())}
    >
      <svg viewBox="0 0 24 24"><path d="m7 6-6 6 6 6m10-12 6 6-6 6M14 3l-4 18" /></svg>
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
      class="save"
      title={titleOf(shortcuts.save)}
      aria-keyshortcuts="Control+S"
      disabled={!session.files.canSave}
      onpointerdown={keepFocus}
      onclick={() => session.run(() => session.files.save())}
    >
      {session.files.verb}
    </button>
  </div>
</header>
<main tabindex="-1" style:--strips={strips}>
  <div class="contents" inert={tools.isShowingKeys}>
    <RegisterMap {map} reading={session.progress === "reading"} />
    {#if showsSource}<SourcePane {session} proportional={workbench.proportional} />{/if}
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
    grid-template-columns: var(--name) minmax(0, 1fr) auto;
    align-items: center;
    height: var(--header);
    margin: 0 var(--edge) 0 var(--inset);
    border-bottom: 1px solid var(--line);
  }
  main {
    position: relative;
    height: calc(100dvh - var(--header));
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
  .actions .save {
    display: block;
    width: auto;
    margin-left: 10px;
    font-size: 15px;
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
  @media (width <= 860px) {
    header {
      grid-template-columns: minmax(108px, 1fr) minmax(100px, 1.15fr) auto;
    }
    .actions {
      gap: 0;
    }
  }
  @media (width < 720px) {
    header {
      grid-template-columns: minmax(0, 1fr) auto;
      grid-template-rows: 45px 44px;
    }
    header > :global(.find) {
      grid-row: 2;
      grid-column: 1 / -1;
    }
    .actions button {
      width: 40px;
      height: 44px;
    }
    .actions .save {
      margin-left: 6px;
      font-size: 14px;
    }
  }
</style>
