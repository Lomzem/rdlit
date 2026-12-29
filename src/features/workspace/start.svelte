<script lang="ts">
  import { Effect } from "effect";
  import { Recent } from "#features/files";
  import type { Workbench } from "./workbench.svelte.ts";

  let { workbench, isDragging }: { workbench: Workbench; isDragging: boolean } = $props();

  let recent = $state<ReturnType<typeof Recent>>();
  const ready = $derived(workbench.isReady && !workbench.isRestoring);
  const pasteKey = /Mac|iPhone|iPad/u.test(globalThis.navigator?.platform) ? "⌘ V" : "Ctrl V";

  function keydown(event: KeyboardEvent) {
    if (
      !ready ||
      !recent ||
      event.defaultPrevented ||
      event.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey
    )
      return;
    if (event.key === "Escape") {
      if (!event.repeat) recent.escape();
      return;
    }
    if (recent.hasPrompt()) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      if (recent.step(event.key === "ArrowDown" ? 1 : -1)) event.preventDefault();
      return;
    }
    const key = event.key.toLowerCase();
    if (event.repeat || (key !== "n" && key !== "o")) return;
    event.preventDefault();
    if (key === "n") workbench.create(true);
    else workbench.pick();
  }

  function paste(event: ClipboardEvent) {
    if (!ready || event.defaultPrevented || recent?.hasPrompt()) return;
    const text = event.clipboardData?.getData("text/plain");
    if (text) workbench.paste(Effect.succeed(text));
  }
</script>

<svelte:window onkeydown={keydown} onpaste={paste} />

<header>
  <h1>rdlit</h1>
  <div class={["actions", { ready }]}>
    <button
      class="new"
      aria-keyshortcuts="N"
      onclick={(event) => workbench.create(event.detail === 0)}
    >
      <kbd aria-hidden="true">N</kbd> New
    </button>
    <button aria-keyshortcuts="O" onclick={() => workbench.pick()}>
      <kbd aria-hidden="true">O</kbd> Open…
    </button>
    <button aria-keyshortcuts="Control+V Meta+V" onclick={() => workbench.paste()}>
      <kbd class="paste" aria-hidden="true">{pasteKey}</kbd> Paste…
    </button>
  </div>
</header>
<main class={{ dragging: isDragging }} tabindex="-1">
  {#if !workbench.isRestoring}
    <Recent
      bind:this={recent}
      fact={workbench.waiting ?? workbench.unread}
      changes={workbench.ended}
      onopen={(id, name) => workbench.open(id, name)}
      onclose={() => (workbench.unread = undefined)}
    />
  {/if}
</main>

<style>
  header {
    display: grid;
    grid-template-columns: var(--name) minmax(0, 1fr);
    align-items: center;
    height: var(--header);
    margin: 0 var(--edge) 0 var(--inset);
    border-bottom: 1px solid var(--line);
  }
  h1 {
    font-size: 18px;
    font-weight: 500;
  }
  .actions {
    display: flex;
    gap: 28px;
    align-items: center;
    color: var(--focus);
    font-size: 17px;
  }
  .actions:not(.ready) {
    visibility: hidden;
  }
  button {
    display: flex;
    gap: 7px;
    align-items: center;
    height: 44px;
    white-space: nowrap;
  }
  kbd {
    min-width: 19px;
    padding: 0 4px;
    border: 1px solid var(--line);
    color: var(--quiet);
    font: 13px/18px var(--font-label);
    text-align: center;
  }
  .new kbd {
    border-color: color-mix(in srgb, currentcolor 50%, transparent);
    color: inherit;
  }
  .new {
    height: 36px;
    padding: 0 20px;
    background: var(--focus);
    color: var(--focus-ink);
    font-weight: 500;
    outline-color: var(--focus-ink);
    outline-offset: -4px;
  }
  button:hover:not(.new) {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .new:hover {
    background: color-mix(in srgb, var(--focus) 85%, var(--fg));
  }
  main {
    position: relative;
    height: calc(100dvh - var(--header));
  }
  .dragging {
    background: var(--hover);
  }
  @media (width < 720px) {
    header {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: 44px 44px;
    }
    .new {
      height: 44px;
      padding: 0 12px;
    }
    .actions {
      gap: clamp(14px, 5vw, 28px);
      font-size: 16px;
    }
    h1 {
      font-size: 16px;
    }
  }
  @media (width < 390px) {
    .paste {
      display: none;
    }
  }
</style>
