<script lang="ts">
  import { Effect } from "effect";
  import type { Workbench } from "./workbench.svelte.ts";

  let { workbench, onpick }: { workbench: Workbench; onpick: () => void } = $props();

  function paste(event: ClipboardEvent) {
    const text = event.clipboardData?.getData("text/plain");
    if (text) workbench.paste(Effect.succeed(text));
  }
</script>

<svelte:window onpaste={paste} />

<header>
  <h1>rdlit</h1>
  <div class={["actions", { ready: workbench.isReady }]}>
    <button onclick={onpick}>Open…</button>
    <button onclick={() => workbench.paste()}>Paste…</button>
    <button onclick={() => workbench.create()}>New</button>
  </div>
</header>
<main>
  {#if workbench.unread}
    <div role="alert"><b>{workbench.unread}</b> Cannot read</div>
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
    gap: 35px;
    color: var(--focus);
    font-size: 16px;
  }
  .actions:not(.ready) {
    visibility: hidden;
  }
  button {
    height: 44px;
  }
  [role="alert"] {
    margin: 0 var(--inset);
    color: var(--bad);
    line-height: var(--strip);
  }
  b {
    margin-right: 12px;
    font-weight: 600;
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
