<script lang="ts">
  import type { Changes, Offer } from "./changes.svelte.ts";
  import { columnsOf, markOf } from "./plot.ts";

  let { changes, version }: { changes: Changes; version: Offer } = $props();

  const MOST_BARS = 12;

  const comparison = $derived(changes.choice.comparisonOf(version.older));
  const isCurrent = $derived(
    version.older !== undefined && version.older === changes.choice.current,
  );
  /** The registers that differ, as they were. A new one has no older layout. */
  const bars = $derived.by(() => {
    if (!comparison) return [];
    const length = Math.min(MOST_BARS, comparison.size);
    return Array.from({ length }, (_, row) => comparison.row(row)).map(({ before, width }) => {
      const columns = columnsOf(width);
      const fields = before < 0 ? [] : comparison.before.fields(before);
      return {
        columns,
        marks: fields.map((field) => ({
          ...markOf({ ...field, isGone: false }, columns),
          isRead: field.access === "read" || field.access === "none",
        })),
      };
    });
  });
</script>

<button aria-current={isCurrent || undefined} onclick={version.choose}>
  <span class="label">
    <span>{version.label}</span><span class="detail">{version.detail}</span>
  </span>
  <span class="print" aria-hidden="true">
    {#each bars as { columns, marks }, index (index)}
      <span class="bar" style:--columns={columns}>
        {#each marks as { column, bits, isRead }, mark (mark)}
          <i class={{ read: isRead }} style:--from={column} style:--bits={bits}></i>
        {/each}
      </span>
    {/each}
  </span>
</button>

<style>
  button {
    display: grid;
    grid-template-columns: var(--name) minmax(0, 1fr);
    align-items: center;
    min-height: 54px;
    padding: 11px 0;
  }
  .label {
    display: flex;
    gap: 12px;
    align-items: baseline;
    justify-content: space-between;
    min-width: 0;
    padding: 0 24px 0 8px;
  }
  .detail {
    overflow: hidden;
    color: var(--quiet);
    font-size: 13px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  [aria-current] .label,
  [aria-current] .detail {
    color: var(--focus);
  }
  [aria-current] .label > span {
    text-decoration: underline;
    text-underline-offset: 4px;
  }
  .print {
    display: grid;
    gap: 1px;
  }
  .bar {
    display: grid;
    grid-template-columns: repeat(var(--columns), minmax(0, 1fr));
    height: 4px;
    background: var(--track);
  }
  i {
    grid-row: 1;
    grid-column: var(--from) / span var(--bits);
    background: var(--bit);
    box-shadow: inset -2px 0 var(--bg);
  }
  .read {
    background: var(--read);
  }
  @media (width < 720px) {
    button {
      grid-template-columns: minmax(0, 1fr);
      gap: 4px;
      padding-block: 8px;
    }
    .label {
      padding: 0 8px;
    }
  }
</style>
