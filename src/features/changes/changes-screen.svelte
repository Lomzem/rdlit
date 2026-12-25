<script lang="ts">
  import { numbersOf, Ruler } from "#features/map";
  import ChangeRows from "./change-rows.svelte";
  import type { Changes } from "./changes.svelte.ts";
  import Paper from "./paper.svelte";
  import Strip from "./strip.svelte";
  import Versions from "./versions.svelte";

  interface Props {
    changes: Changes;
    /** How many strips of the page cover its end. */
    level: number;
  }

  let { changes, level }: Props = $props();

  const { choice, review } = $derived(changes);
  const comparison = $derived(changes.comparison);
  const isVersions = $derived(changes.screen === "versions");
  const strips = $derived(level + Number(changes.hasStrip));
</script>

<svelte:window onresize={() => (review.width = innerWidth)} />

<div class={["screen", { covered: strips > 0, versions: isVersions }]} style:--strips={strips}>
  <div class="axis">
    {#if isVersions}
      <span class="heading">Compare with</span>
    {:else}
      <div class="sides" bind:clientWidth={review.nameWidth}>
        <button aria-label="Compare with" onclick={() => changes.open("versions")}>
          {choice.current?.name ?? changes.baseName}<span class="fold" aria-hidden="true">⌄</span>
        </button>
        <span>{comparison?.isPartial ? "?" : "→"}</span>
        <span class="file">{changes.name}</span>
      </div>
    {/if}
    <div class="ruler" bind:clientWidth={review.barWidth}>
      <Ruler width={review.barWidth} numbers={numbersOf(comparison?.after.msb0 ?? false)} />
    </div>
  </div>
  {#if isVersions}
    <Versions {changes} />
  {:else}
    <ChangeRows {changes} />
    {#if changes.screen !== "changes"}<Paper {changes} />{/if}
  {/if}
  {#if changes.hasStrip}<Strip {changes} {level} />{/if}
</div>

<style>
  .screen {
    --axis: 48px;
    --bottom: 18px;
    display: grid;
    position: relative;
    grid-template-rows: var(--axis) minmax(0, 1fr) var(--bottom);
    height: 100%;
    padding: 0 var(--edge) 0 var(--inset);
  }
  .covered {
    --bottom: calc(var(--strips) * var(--strip));
  }
  .versions {
    --axis: var(--ruler);
  }
  .axis {
    display: grid;
    grid-template-rows: 42px;
    grid-template-columns: var(--name) minmax(0, 1fr);
    align-items: center;
    color: var(--quiet);
    font-size: 14px;
  }
  .heading {
    padding-left: 23px;
  }
  .sides {
    display: flex;
    gap: 14px;
    align-items: center;
    min-width: 0;
    padding: 0 26px 0 23px;
    white-space: nowrap;
  }
  .sides button {
    flex: 0 1 auto;
    height: 34px;
    overflow: hidden;
    color: var(--focus);
    text-overflow: ellipsis;
  }
  .fold {
    margin-left: 5px;
  }
  .file {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  @media (width <= 1160px) {
    .sides {
      padding-left: 18px;
    }
  }
  @media (width < 720px) {
    .screen {
      --axis: 66px;
    }
    .versions {
      --axis: 28px;
    }
    .axis {
      grid-template-rows: 38px 28px;
      grid-template-columns: minmax(0, 1fr);
    }
    .versions .axis {
      grid-template-rows: 28px;
    }
    .versions .ruler {
      display: none;
    }
    .heading,
    .sides {
      padding: 0;
    }
    .sides button {
      height: 36px;
      font-size: 13px;
    }
  }
</style>
