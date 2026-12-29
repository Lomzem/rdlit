<script lang="ts">
  import { Effect } from "effect";
  import { Recent } from "#features/files";
  import type { Workbench } from "./workbench.svelte.ts";

  let { workbench, isDragging }: { workbench: Workbench; isDragging: boolean } = $props();

  function paste(event: ClipboardEvent) {
    const text = event.clipboardData?.getData("text/plain");
    if (text) workbench.paste(Effect.succeed(text));
  }
</script>

<svelte:window onpaste={paste} />

<header>
  <h1>rdlit</h1>
  <div class={["actions", { ready: workbench.isReady }]}>
    <button class="new" onclick={() => workbench.create()}>New</button>
    <button onclick={() => workbench.pick()}>Open…</button>
    <button onclick={() => workbench.paste()}>Paste…</button>
  </div>
</header>
<main class={{ dragging: isDragging }} tabindex="-1">
  {#if !workbench.isRestoring}
    <Recent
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
    height: 44px;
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
      grid-template-rows: 45px 44px;
    }
    .new {
      height: 44px;
    }
    h1 {
      font-size: 16px;
    }
  }
</style>
