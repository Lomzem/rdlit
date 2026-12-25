<script lang="ts">
  import type { Snippet } from "svelte";
  import { returnFocus } from "./return-focus.ts";

  interface Props {
    isBad?: boolean;
    /** Another number shows the fact again. */
    flash?: number;
    fact: Snippet;
    actions?: Snippet;
  }

  let { isBad = false, flash = 0, fact, actions }: Props = $props();
</script>

<div class="strip" {@attach returnFocus}>
  <div class={["fact", { bad: isBad }]} role="status">
    {#key flash}<div class={["text", { flash: flash > 0 }]}>{@render fact()}</div>{/key}
  </div>
  {#if actions}<div class="actions">{@render actions()}</div>{/if}
</div>

<style>
  .strip {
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
    line-height: 22px;
  }
  .fact {
    flex: 1;
    min-width: 0;
  }
  .bad {
    color: var(--bad);
  }
  .text {
    display: flex;
    gap: 15px;
  }
  .flash {
    animation: flash 700ms;
  }
  @keyframes flash {
    from {
      background: var(--focus);
      color: var(--bg);
    }
  }
  .actions {
    display: flex;
    flex: none;
    gap: 22px;
  }
  .actions :global(button) {
    min-height: 24px;
    color: var(--focus);
  }
  @media (width < 720px) {
    .strip {
      flex-wrap: wrap;
      gap: 0 22px;
      align-content: center;
      padding: 0;
      font-size: 14px;
    }
    .fact {
      flex: 1 0 100%;
    }
    .text {
      flex-wrap: wrap;
      gap: 0 12px;
    }
    .actions :global(button) {
      min-height: 40px;
    }
  }
</style>
