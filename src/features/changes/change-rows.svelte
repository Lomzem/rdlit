<script lang="ts">
  import ChangeRow from "./change-row.svelte";
  import type { Changes } from "./changes.svelte.ts";
  import Others from "./others.svelte";

  let { changes }: { changes: Changes } = $props();

  const { choice, review } = $derived(changes);
  const comparison = $derived(changes.comparison);
</script>

<div
  class="viewport"
  role="presentation"
  bind:clientHeight={review.viewHeight}
  onscroll={({ currentTarget }) => (review.scrollTop = currentTarget.scrollTop)}
  {@attach review.attach}
>
  {#if comparison && comparison.size > 0}
    <div class="canvas" style:--height="{review.list.height}px">
      {#each review.places as place (review.list.rowAt(place))}
        {const row = $derived(review.list.rowAt(place))}
        <section style:--top="{review.list.top(place)}px">
          {#if row < 0}
            <Others {review} {comparison} />
          {:else}
            <ChangeRow {changes} {comparison} {row} />
          {/if}
        </section>
      {/each}
    </div>
  {:else if comparison}
    <div class="same">
      <!-- A map with a missing part can hide a change. -->
      {choice.current?.name}
      {comparison.isPartial ? "?" : "="}
      {changes.name}
    </div>
  {/if}
</div>

<style>
  .viewport {
    position: relative;
    min-width: 0;
    overflow: hidden auto;
    overflow-anchor: none;
    scrollbar-color: var(--line) transparent;
    scrollbar-width: thin;
  }
  .canvas {
    position: relative;
    height: var(--height);
  }
  section {
    position: absolute;
    inset: var(--top) 0 auto;
  }
  .same {
    display: grid;
    height: 45vh;
    place-items: center;
    font-size: 24px;
    font-weight: 600;
  }
</style>
