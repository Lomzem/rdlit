<script lang="ts">
  import BottomStrip from "#lib/ui/bottom-strip.svelte";
  import type { Session } from "./session.svelte.ts";

  let { session, level }: { session: Session; level: number } = $props();

  const problem = $derived(session.problem);
  const isStopped = $derived(session.progress === "stopped");
  const canGo = $derived(session.source === "closed" || session.problems.length > 1);
</script>

<BottomStrip isBad {level}>
  {#snippet fact()}
    {#if isStopped}
      <b>{session.view.name}</b> <span>Compiler stopped</span>
    {:else if problem}
      <b>{problem.owner}</b>
      <span class="place">{problem.line}:{problem.column}</span>
      <span class="message">{problem.message}</span>
    {/if}
  {/snippet}
  {#snippet actions()}
    {#if isStopped}
      <button onclick={() => session.retry()}>Retry</button>
    {:else if problem}
      {#if problem.repair}
        <button title="Ctrl ." onclick={() => session.repair()}>
          Insert {problem.repair.insert}
        </button>
      {/if}
      {#if canGo}
        <button onclick={() => session.showNextProblem()}>Go to F8</button>
      {/if}
      {#if session.view.canUndo}
        <button onclick={() => session.document.undo()}>Undo</button>
      {/if}
    {/if}
  {/snippet}
</BottomStrip>

<style>
  b {
    font-weight: 600;
  }
  .message {
    display: -webkit-box;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
  }
  .place {
    font-family: var(--font-number);
    font-size: 14px;
  }
</style>
