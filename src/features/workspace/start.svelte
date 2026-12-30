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

<div class="start">
  <header>
    <h1>rdlit</h1>
    <div class={["actions", { ready }]}>
      <button
        class="new"
        aria-keyshortcuts="N"
        title="New · N"
        onclick={(event) => workbench.create(event.detail === 0)}
      >
        New <kbd aria-hidden="true">N</kbd>
      </button>
      <button aria-keyshortcuts="O" title="Open · O" onclick={() => workbench.pick()}>
        Open… <kbd aria-hidden="true">O</kbd>
      </button>
      <button
        aria-keyshortcuts="Control+V Meta+V"
        title="Paste · {pasteKey}"
        onclick={() => workbench.paste()}
      >
        Paste… <kbd aria-hidden="true">{pasteKey}</kbd>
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
</div>

<style>
  .start {
    --margin: max(var(--inset), (100vw - 960px) / 2);
    display: grid;
    grid-template-rows: auto minmax(0, 1fr);
    height: 100dvh;
    padding-top: clamp(24px, 9vh, 96px);
  }
  header {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin: 0 var(--margin) clamp(24px, 6vh, 64px);
  }
  h1 {
    font-size: 38px;
    font-weight: 600;
    line-height: 1.125;
    letter-spacing: -0.045em;
  }
  .actions {
    display: flex;
    gap: 26px;
    align-items: center;
    font-size: 17px;
    font-weight: 500;
  }
  .actions:not(.ready) {
    visibility: hidden;
  }
  button {
    display: flex;
    gap: 8px;
    align-items: center;
    min-height: 44px;
    white-space: nowrap;
  }
  kbd {
    min-width: 18px;
    padding-inline: 3px;
    border-bottom: 1px solid var(--line-strong);
    color: var(--quiet);
    font: 12px/17px var(--font-source);
    text-align: center;
  }
  .new,
  button:hover {
    color: var(--focus);
  }
  button:hover {
    text-decoration: underline;
    text-underline-offset: 4px;
  }
  main {
    position: relative;
  }
  .dragging {
    background: var(--hover);
  }
  .start:not(:has(:global(#recent))) header {
    flex-direction: column;
    gap: 32px;
    margin-block: max(0px, 36dvh - 110px) 0;
  }
  @media (width < 720px) {
    header {
      flex-direction: column;
      align-items: start;
      gap: 14px;
    }
    .actions {
      width: 100%;
      max-width: 350px;
      justify-content: space-between;
      gap: 0;
      font-size: 16px;
    }
    button {
      gap: 6px;
    }
    .start:not(:has(:global(#recent))) header {
      align-items: center;
    }
  }
  @media (width < 720px) and (hover: none) and (pointer: coarse) {
    kbd {
      display: none;
    }
  }
  @media (height <= 540px), (width < 720px) {
    .start {
      padding-top: 18px;
    }
    header {
      margin-bottom: 16px;
    }
    h1 {
      font-size: 32px;
    }
  }
</style>
