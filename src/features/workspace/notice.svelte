<script lang="ts">
  import type { Session } from "./session.svelte.ts";

  let { session }: { session: Session } = $props();

  const problem = $derived(session.problem);
  const canGo = $derived(session.source === "closed" || session.problems.length > 1);
</script>

<div class="notice" role="status">
  {#if session.progress === "stopped"}
    <div class="fact"><b>{session.view.name}</b> <span>Compiler stopped</span></div>
    <button onclick={() => session.retry()}>Retry</button>
  {:else if problem}
    <div class="fact">
      <b>{problem.owner}</b>
      <span class="place">{problem.line}:{problem.column}</span>
      <span>{problem.message}</span>
    </div>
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
</div>

<style>
  .notice {
    display: flex;
    position: absolute;
    right: var(--edge);
    bottom: 0;
    left: var(--inset);
    z-index: 9;
    gap: 22px;
    align-items: flex-start;
    height: var(--strip);
    padding-top: 25px;
    border-top: 1px solid var(--line);
    background: var(--bg);
    /* The rows are 8 pixels wider at this side. */
    box-shadow: -8px 1px var(--bg);
    line-height: 22px;
  }
  .fact {
    display: flex;
    flex: 1;
    gap: 15px;
    min-width: 0;
    color: var(--bad);
  }
  .fact > :last-child {
    display: -webkit-box;
    overflow: hidden;
    -webkit-box-orient: vertical;
    -webkit-line-clamp: 2;
    line-clamp: 2;
  }
  b {
    font-weight: 600;
  }
  .place {
    font-family: var(--font-number);
    font-size: 14px;
  }
  button {
    flex: none;
    min-height: 24px;
    color: var(--focus);
  }
  @media (width < 720px) {
    .notice {
      flex-wrap: wrap;
      gap: 0 22px;
      align-content: center;
      padding: 0;
      font-size: 14px;
    }
    .fact {
      flex: 1 0 100%;
      flex-wrap: wrap;
      gap: 0 12px;
    }
    button {
      min-height: 40px;
    }
  }
</style>
