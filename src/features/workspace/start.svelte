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
    <button onclick={() => workbench.pick()}>Open…</button>
    <button onclick={() => workbench.paste()}>Paste…</button>
    <button onclick={() => workbench.create()}>New</button>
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
    gap: 36px;
    color: var(--focus);
    font-size: 17px;
  }
  .actions:not(.ready) {
    visibility: hidden;
  }
  button {
    height: 44px;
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
    h1 {
      font-size: 16px;
    }
    .actions {
      gap: 28px;
    }
  }
</style>
