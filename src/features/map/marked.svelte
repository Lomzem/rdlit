<script lang="ts">
  import type { Marked } from "./find.ts";

  let { parts, onBar = false }: { parts: Marked; onBar?: boolean } = $props();
</script>

{#each parts as part, index (index)}
  {#if index % 2 === 1}<mark class={{ "on-bar": onBar }}>{part}</mark>{:else}{part}{/if}
{/each}

<style>
  mark {
    background: var(--match);
    color: var(--match-ink);
    text-decoration: underline light-dark(var(--focus), transparent) 1px;
    text-underline-offset: 2px;
  }
  .on-bar {
    background: var(--bit-match);
    color: var(--bit-match-ink);
  }
</style>
