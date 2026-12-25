<script lang="ts">
  import { MapPanel, type MapState } from "#features/map";
  import type { Formatting } from "./formatting.svelte.ts";
  import { INDENTS } from "./indent.ts";

  interface Props {
    formatting: Formatting;
    map: MapState;
    onapply: () => void;
    onclose: () => void;
  }

  let { formatting, map, onapply, onclose }: Props = $props();

  let bodyHeight = $state(0);
</script>

<MapPanel
  {map}
  label="Format"
  {bodyHeight}
  isWaiting={formatting.isWaiting}
  isTaken={formatting.isTaken}
  {onapply}
  {onclose}
>
  {#snippet title()}<h2>Format</h2>{/snippet}
  <div class="tools" bind:offsetHeight={bodyHeight}>
    <div class="indent" role="group" aria-label="Indent">
      <span>Indent</span>
      {#each INDENTS as indent, index (index)}
        <button
          aria-pressed={formatting.indent === indent}
          onclick={() => formatting.choose(indent)}
        >
          {indent}
        </button>
      {/each}
    </div>
    <pre class={{ old: formatting.isWaiting }}>{formatting.sample}</pre>
  </div>
</MapPanel>

<style>
  .tools {
    display: grid;
    grid-template-columns: calc(var(--name) - 1px) minmax(0, 1fr);
    align-items: start;
    padding: 12px 0;
  }
  .indent {
    display: flex;
    gap: 8px;
    align-items: baseline;
    padding-left: var(--text-inset);
  }
  button {
    min-width: 40px;
    height: 40px;
    padding: 0 10px;
    color: var(--focus);
    text-align: center;
  }
  button[aria-pressed="true"] {
    box-shadow: inset 0 0 0 2px var(--focus);
  }
  pre {
    padding: 6px 0;
    overflow: auto;
    font: 14px / 27px var(--font-source);
    scrollbar-width: none;
    white-space: pre;
  }
  .old {
    opacity: 0.4;
  }
  @media (width < 960px) {
    .tools {
      display: block;
    }
    pre {
      padding: 6px var(--text-inset);
      overflow-wrap: anywhere;
      white-space: pre-wrap;
    }
  }
  @media (width < 720px) {
    pre {
      font-size: 12px;
    }
  }
</style>
