<script lang="ts">
  import type { Changes, Offer } from "./changes.svelte.ts";
  import type { Kind } from "./older.ts";
  import { columnsOf, markOf } from "./plot.ts";

  let { changes, version }: { changes: Changes; version: Offer } = $props();

  const MOST_BARS = 12;
  const LABELS: Readonly<Record<Kind, string>> = {
    saved: "Last save",
    head: "HEAD",
    branch: "Branch",
    tag: "Tag",
    commit: "Commit",
    file: "File",
    paste: "Paste",
  };

  const comparison = $derived(changes.choice.comparisonOf(version.older));
  const issue = $derived(changes.choice.issueOf(version.older));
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

<div class="version">
  <button data-version aria-current={isCurrent || undefined} onclick={version.choose}>
    <span class="label">
      <span>{LABELS[version.kind]}</span><span class="detail">{version.detail}</span>
    </span>
    <!-- Without a bar, both versions are equal. So one without an answer needs a sign. -->
    {#if issue}
      <span class="issue">{issue}</span>
    {:else if version.older && !comparison}
      <span class="detail">◷</span>
    {:else}
      <span class="print" aria-hidden="true">
        {#each bars as { columns, marks }, index (index)}
          <span class="bar" style:--columns={columns}>
            {#each marks as { column, bits, isRead }, mark (mark)}
              <i class={{ read: isRead }} style:--from={column} style:--bits={bits}></i>
            {/each}
          </span>
        {/each}
      </span>
    {/if}
  </button>
  {#if version.toggle}
    <button
      class="fold"
      aria-label="Other {LABELS[version.kind]}"
      aria-expanded={changes.choice.offers.openKind === version.kind}
      onclick={version.toggle}
    >
      ⌄
    </button>
  {/if}
</div>

<style>
  .version {
    position: relative;
  }
  .fold {
    position: absolute;
    top: 0;
    left: calc(var(--name) - 24px);
    width: 24px;
    height: 100%;
    color: var(--quiet);
    text-align: center;
  }
  .fold:is(:hover, :focus-visible, [aria-expanded="true"]) {
    color: var(--focus);
  }
  [data-version] {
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
  .issue {
    overflow: hidden;
    color: var(--bad);
    font-size: 13px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  [aria-current] .label > span {
    text-decoration: underline;
    text-underline-offset: 4px;
  }
  /* Its box cuts what is outside of it, so the line needs room. */
  [aria-current] .label > .detail {
    margin-bottom: -4px;
    padding-bottom: 4px;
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
    .version:has(.fold) .label {
      padding-right: 32px;
    }
    .fold {
      right: 0;
      left: auto;
      height: 34px;
    }
    [data-version] {
      grid-template-columns: minmax(0, 1fr);
      gap: 4px;
      padding-block: 8px;
    }
    .label {
      padding: 0 8px;
    }
  }
</style>
