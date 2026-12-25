<script lang="ts">
  import { FindBox, RegisterMap } from "#features/map";
  import FileMenu from "./file-menu.svelte";
  import { keysOf } from "./keys.ts";
  import LeaveGuard from "./leave-guard.svelte";
  import Notice from "./notice.svelte";
  import type { Session } from "./session.svelte.ts";
  import SourcePane from "./source-pane.svelte";
  import type { Workbench } from "./workbench.svelte.ts";

  interface Props {
    workbench: Workbench;
    session: Session;
    onpick: () => void;
  }

  let { workbench, session, onpick }: Props = $props();

  const map = $derived(session.map);
  const showsSource = $derived(session.source !== "closed");
  const keydown = $derived(keysOf(session));

  /** The register, field or Find box keeps the focus, so that closing the source gives it back. */
  function keepFocus(event: PointerEvent) {
    event.preventDefault();
  }
</script>

<svelte:window onkeydown={keydown} />
{#if session.hasUnsaved}<LeaveGuard />{/if}
<svelte:document onvisibilitychange={() => session.takeFree()} />

<header>
  <FileMenu {workbench} {session} {onpick} />
  <FindBox
    {map}
    bind:input={session.find}
    onsearch={() => session.beginSearch()}
    onleave={() => session.endSearch()}
  />
  <div class="actions">
    <button
      class={["source", { broken: session.notice }]}
      title="Full source · Ctrl E"
      aria-label="Full source"
      aria-pressed={showsSource}
      onpointerdown={keepFocus}
      onclick={() => session.toggleSource()}
    >
      <svg viewBox="0 0 24 24"><path d="m7 6-6 6 6 6m10-12 6 6-6 6M14 3l-4 18" /></svg>
    </button>
    <button
      title="Undo · Ctrl Z"
      aria-label="Undo"
      disabled={!session.canUndo}
      onpointerdown={keepFocus}
      onclick={() => session.undo()}
    >
      <svg viewBox="0 0 24 24"><path d="M9 5 3 11l6 6M4 11h10q7 0 7 8" /></svg>
    </button>
  </div>
</header>
<main>
  <RegisterMap {map} reading={session.progress === "reading"} />
  {#if showsSource}<SourcePane {session} proportional={workbench.proportional} />{/if}
  {#if session.notice}<Notice {session} />{/if}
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
  }
</style>
