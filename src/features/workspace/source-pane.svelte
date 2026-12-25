<script lang="ts">
  import { SourceEditor } from "#features/source";
  import type { Session } from "./session.svelte.ts";

  let { session, proportional }: { session: Session; proportional: boolean } = $props();

  const isRaised = $derived(session.notice || session.map.showsStrip);
</script>

<section class={[session.source, { raised: isRaised }]} aria-label="Source">
  <div class="bar">
    <span class="name">{session.view.name}</span>
    <span class="place">{session.caret.line}:{session.caret.column}</span>
    {#if session.source === "below"}
      <button class="map" onclick={() => session.hideSource()}>Map</button>
    {/if}
    <button class="close" aria-label="Close source" onclick={() => session.hideSource()}>×</button>
  </div>
  <div class="paper">
    <div class="lines">
      <SourceEditor
        document={session.document}
        position={session.startPosition}
        {proportional}
        onready={(editor) => session.attach(editor)}
        onrefuse={() => session.files.refuse()}
        oncaret={(caret, isUser) => session.moveCaret(caret, isUser)}
      />
    </div>
  </div>
</section>

<style>
  section {
    --line-height: 27px;
    display: grid;
    position: absolute;
    right: var(--edge);
    bottom: 0;
    z-index: 5;
    background: var(--bg);
  }
  .raised {
    bottom: var(--strip);
  }
  .beside {
    top: 0;
    grid-template-rows: var(--ruler) minmax(0, 1fr);
    width: var(--source);
  }
  .below {
    top: calc(var(--ruler) + var(--peek));
    left: var(--inset);
    grid-template-rows: 46px minmax(0, 1fr);
    border-block: 1px solid var(--line);
  }
  .bar {
    display: flex;
    gap: 12px;
    align-items: center;
    min-width: 0;
    padding-left: 12px;
    color: var(--quiet);
    font-size: 14px;
  }
  .below .bar {
    background: var(--hover);
    color: var(--fg);
  }
  .name {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .below .name {
    font-size: 15px;
    font-weight: 500;
  }
  .place {
    color: var(--quiet);
    font: 13px var(--font-number);
  }
  button {
    height: 36px;
    color: var(--focus);
  }
  .map {
    padding: 0 14px;
    font-size: 15px;
  }
  .close {
    width: 36px;
    font-size: 20px;
    text-align: center;
  }
  .paper {
    min-height: 0;
    padding: 8px 0;
  }
  /* Only whole lines show. */
  .lines {
    height: round(down, 100%, var(--line-height));
  }
  @media (width < 720px) {
    section {
      --line-height: 24px;
    }
    .below {
      grid-template-rows: 42px minmax(0, 1fr);
    }
    .bar {
      gap: 0;
      padding-left: 4px;
    }
  }
</style>
