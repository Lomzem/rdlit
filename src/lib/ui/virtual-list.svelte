<script lang="ts" generics="Item">
  import type { Snippet } from "svelte";

  interface Props {
    items: readonly Item[];
    keyOf: (item: Item) => unknown;
    /** The height of a row that nobody has seen yet, in pixels. */
    estimate: number;
    row: Snippet<[Item]>;
    labelledby?: string;
    label?: string;
    /** The height of all rows, as far as this list knows. */
    height?: number;
  }

  let { items, keyOf, estimate, row, labelledby, label, height = $bindable() }: Props = $props();

  /** So much more than the view, so that the focus finds the next row. */
  const MARGIN = 400;

  let scrollTop = $state(0);
  let viewHeight = $state(0);
  let heights = $state.raw<ReadonlyMap<unknown, number>>(new Map());

  /** Where each row starts, and at the end the height of all. */
  const tops = $derived.by(() => {
    const all = [0];
    let top = 0;
    for (const item of items) {
      top += heights.get(keyOf(item)) ?? estimate;
      all.push(top);
    }
    return all;
  });
  const total = $derived(tops.at(-1) ?? 0);

  /** The last row that starts at or above a place. */
  function rowAt(place: number) {
    let [low, high] = [0, items.length];
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if ((tops[middle] ?? 0) <= place) low = middle;
      else high = middle - 1;
    }
    return low;
  }

  const first = $derived(rowAt(scrollTop - MARGIN));
  const end = $derived(Math.min(items.length, rowAt(scrollTop + viewHeight + MARGIN) + 1));

  function measure(item: Item, measured: number | null | undefined) {
    const key = keyOf(item);
    if (measured && heights.get(key) !== measured) heights = new Map(heights).set(key, measured);
  }
</script>

<div
  class="scroll"
  bind:clientHeight={viewHeight}
  onscroll={(event) => (scrollTop = event.currentTarget.scrollTop)}
>
  <ul
    aria-labelledby={labelledby}
    aria-label={label}
    style:--above="{tops[first]}px"
    style:--below="{total - (tops[end] ?? total)}px"
    bind:clientHeight={height}
  >
    {#each items.slice(first, end) as item, index (keyOf(item))}
      <li
        aria-setsize={items.length}
        aria-posinset={first + index + 1}
        bind:offsetHeight={null, (measured) => measure(item, measured)}
      >
        {@render row(item)}
      </li>
    {/each}
  </ul>
</div>

<style>
  .scroll {
    height: 100%;
    overflow: auto;
    scrollbar-width: none;
  }
  ul {
    padding: var(--above) 0 var(--below);
  }
</style>
