<script lang="ts">
  import type { ChangedRow, Comparison } from "#features/compile";
  import type { Changes } from "./changes.svelte.ts";

  interface Props {
    changes: Changes;
    comparison: Comparison;
    changed: ChangedRow;
    row: number;
  }

  let { changes, comparison, changed, row }: Props = $props();

  const { undoing } = $derived(changes);
</script>

{#each changed.differences as difference, index (index)}
  {const field = $derived(comparison.fieldOf(changed, difference)?.name)}
  {const reverting = $derived(undoing.of(row, index))}
  <div class="difference">
    <span class={["what", { inner: field !== undefined }]}>
      {#if field !== undefined}<span class="field">{field}</span>{/if}
      <span>{difference.label}</span>
    </span>
    <span class="revision">
      <span>{difference.old}</span>
      <span aria-hidden="true">→</span>
      <strong>{difference.now}</strong>
    </span>
    {#if reverting}
      {const name = $derived(`Revert ${field ?? changed.name} ${difference.label}`)}
      <span class="way">
        {#if reverting.also}<span class="also" aria-hidden="true">{reverting.also}</span>{/if}
        <button
          class="revert"
          aria-label={reverting.also ? `${name}, ${reverting.also}` : name}
          aria-disabled={undoing.isBusy}
          onclick={() => undoing.revert(row, index)}
        >
          Revert
        </button>
      </span>
    {/if}
  </div>
{/each}

<style>
  :global(.details) {
    padding-bottom: 12px;
  }
  .difference {
    display: grid;
    grid-template-columns: var(--name) minmax(0, 1fr) auto;
    align-items: center;
    min-height: 42px;
    font-size: 15px;
  }
  .what {
    padding: 0 18px 0 23px;
    overflow-wrap: anywhere;
  }
  .field {
    margin-right: 11px;
  }
  .revision {
    display: flex;
    gap: 14px;
    align-items: baseline;
    min-width: 0;
    color: var(--quiet);
    overflow-wrap: anywhere;
  }
  .revision > * {
    min-width: 0;
  }
  strong {
    color: var(--fg);
    font-weight: 500;
  }
  .way {
    display: flex;
    gap: 9px;
    align-items: center;
  }
  .also {
    max-width: 260px;
    overflow: hidden;
    color: var(--quiet);
    font-size: 14px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .revert {
    min-height: 40px;
    padding: 0 15px;
    color: var(--focus);
    font-size: 14px;
  }
  .revert[aria-disabled="true"] {
    color: var(--quiet);
  }
  @media (width < 720px) {
    :global(.details) {
      padding-bottom: 4px;
    }
    .difference {
      grid-template-columns: minmax(0, 1fr) auto;
      gap: 0 6px;
      padding: 5px 0;
    }
    .what {
      grid-column: 1 / -1;
      padding: 0 8px;
      color: var(--quiet);
      font-size: 13px;
    }
    .inner {
      padding-top: 6px;
    }
    .revision {
      flex-wrap: wrap;
      gap: 4px 8px;
      padding-left: 8px;
      font-size: 14px;
    }
    .way {
      gap: 4px;
    }
    .also {
      max-width: 150px;
      font-size: 13px;
    }
    .revert {
      min-height: 44px;
      padding: 0 8px;
    }
  }
</style>
