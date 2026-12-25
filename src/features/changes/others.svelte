<script lang="ts">
  import type { Comparison } from "#features/compile";
  import Plot from "./plot.svelte";
  import { plotOf } from "./plot.ts";
  import type { Review } from "./review.svelte.ts";

  let { review, comparison }: { review: Review; comparison: Comparison } = $props();

  const MOST_SAMPLES = 8;

  const count = $derived(comparison.size - comparison.breaking);
  const samples = $derived.by(() => {
    if (review.showsOthers) return [];
    const length = Math.min(MOST_SAMPLES, count);
    return Array.from({ length }, (_, index) => {
      const changed = comparison.row(comparison.breaking + Math.floor((index * count) / length));
      return plotOf(changed, comparison.regions(changed));
    });
  });
</script>

<button
  class={{ open: review.showsOthers }}
  id="change--1"
  aria-expanded={review.showsOthers}
  aria-label="Other changes, {count}"
  onclick={() => review.toggle(review.list.group)}
  onfocus={() => review.focus(review.list.group)}
>
  <span class="identity">
    <span class="fold" aria-hidden="true">{review.showsOthers ? "⌄" : "›"}</span>
    <span class="name">Other changes</span>
    <span class="count">{count.toLocaleString("en-US")}</span>
  </span>
  <span class="samples">
    {#each samples as plot, index (index)}<Plot {plot} isSample />{/each}
  </span>
</button>

<style>
  button {
    display: grid;
    grid-template-columns: var(--name) minmax(0, 1fr);
    align-items: center;
    width: 100%;
    height: 85px;
    margin-top: 24px;
    border-top: 1px solid var(--line);
    color: var(--quiet);
    font-size: 16px;
  }
  button:focus-visible,
  button:hover {
    outline: none;
    background: var(--hover);
  }
  button:focus-visible .name {
    text-decoration: underline;
    text-underline-offset: 4px;
  }
  .open {
    color: var(--fg);
  }
  .identity {
    display: grid;
    grid-template-columns: 23px minmax(0, 1fr) auto;
    align-items: baseline;
    padding-right: 26px;
  }
  .fold {
    font-size: 20px;
  }
  .count {
    padding-left: 8px;
    color: var(--quiet);
    font-size: 14px;
    text-align: right;
  }
  .samples {
    display: grid;
    gap: 2px;
  }
  @media (width <= 1160px) {
    .identity {
      padding-right: 14px;
    }
  }
  @media (width < 720px) {
    button {
      grid-template-rows: 30px 42px;
      grid-template-columns: minmax(0, 1fr);
      align-content: center;
      height: 78px;
      font-size: 15px;
    }
    .identity {
      grid-template-columns: 21px minmax(0, 1fr) auto;
      padding: 0 2px;
    }
    .count {
      font-size: 13px;
    }
  }
</style>
