<script lang="ts">
  import type { Sheet } from "#features/compile";
  import { blocksOf, wordsOf } from "./strip.ts";

  /** The last word of some registers, each as a thin bar. */
  let { sheet, nodes }: { sheet: Sheet; nodes: readonly number[] } = $props();

  const bars = $derived(
    nodes.map((node) => {
      const word = wordsOf(sheet.width(node), sheet.isMsb0(node)).at(-1);
      const fields = sheet.fields(node);
      const blocks = word ? blocksOf(fields, word) : [];
      return {
        node,
        blocks: blocks.map(({ field, column, bits }) => {
          const access = fields[field]?.access;
          return { field, column, bits, isRead: access === "read" || access === "none" };
        }),
      };
    }),
  );
</script>

<span class="print" aria-hidden="true">
  {#each bars as { node, blocks } (node)}
    <span class="bar">
      {#each blocks as { field, column, bits, isRead } (field)}
        <span
          class={["block", { read: isRead }]}
          style:--column={column}
          style:--bits={bits}
        ></span>
      {/each}
    </span>
  {/each}
</span>

<style>
  .print {
    display: grid;
    gap: 2px;
    width: 100%;
  }
  .bar {
    display: grid;
    grid-template-columns: repeat(32, minmax(0, 1fr));
    height: 4px;
    background: var(--track);
  }
  .block {
    grid-row: 1;
    grid-column: var(--column) / span var(--bits);
    height: 4px;
    margin-right: 2px;
    background: var(--bit);
    box-shadow: 2px 0 light-dark(transparent, var(--bg));
  }
  .read {
    background: var(--read);
  }
</style>
