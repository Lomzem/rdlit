<script lang="ts">
  import type { Snippet } from "svelte";
  import { returnFocus } from "./return-focus.ts";

  interface Props {
    isBad?: boolean;
    /** Another number shows the fact again. */
    flash?: number;
    /** Whether it stands on another strip. */
    isRaised?: boolean;
    fact?: Snippet;
    actions?: Snippet;
    onclose?: (() => void) | undefined;
  }

  let { isBad = false, flash = 0, isRaised = false, fact, actions, onclose }: Props = $props();
</script>

<div class={["strip", { raised: isRaised }]} {@attach returnFocus}>
  <div class={["fact", { bad: isBad }]} role="status">
    {#key flash}<div class={["text", { flash: flash > 0 }]}>{@render fact?.()}</div>{/key}
  </div>
  {#if actions || onclose}
    <div class="actions">
      {@render actions?.()}
      {#if onclose}<button class="close" aria-label="Close" onclick={onclose}>×</button>{/if}
    </div>
  {/if}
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
  .raised {
    bottom: var(--strip);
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
  .actions .close {
    width: 44px;
    font-size: 20px;
    text-align: end;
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
    .actions .close:first-child {
      text-align: start;
    }
  }
</style>
