<script lang="ts">
  import type { ChangedRow, Comparison, Sheet } from "#features/compile";
  import { columnsOf, markOf } from "./plot.ts";

  interface Props {
    comparison: Comparison;
    changed: ChangedRow;
  }

  let { comparison, changed }: Props = $props();

  const columns = $derived(columnsOf(changed.width));

  /** The fields of one side. The ones that differ have the strong colour. */
  function barsOf(sheet: Sheet, node: number, side: "before" | "after") {
    if (node < 0) return [];
    const touched = new Set(changed.differences.map((difference) => difference[side]));
    return sheet.fields(node).map((field, index) => ({
      ...markOf({ ...field, isGone: false }, columns),
      isTouched: touched.has(index),
    }));
  }

  const words = $derived([
    barsOf(comparison.before, changed.before, "before"),
    barsOf(comparison.after, changed.after, "after"),
  ]);
</script>

<span class="pair" style:--columns={columns} aria-hidden="true">
  {#each words as bars, index (index)}
    <span class="word">
      {#each bars as { column, bits, isTouched }, field (field)}
        <i class={{ touched: isTouched }} style:--from={column} style:--bits={bits}></i>
      {/each}
    </span>
  {/each}
</span>

<style>
  .pair {
    display: grid;
    gap: 5px;
  }
  .word {
    display: grid;
    grid-template-columns: repeat(var(--columns), minmax(0, 1fr));
    height: 21px;
    background: var(--track);
  }
  .word:first-child {
    height: 7px;
  }
  i {
    grid-row: 1;
    grid-column: var(--from) / span var(--bits);
    background: var(--line);
    box-shadow: inset -2px 0 var(--pad);
  }
  .touched {
    background: var(--bit);
    box-shadow:
      inset 0 0 0 1px light-dark(var(--bit-edge), transparent),
      inset -2px 0 light-dark(transparent, var(--pad));
  }
</style>
