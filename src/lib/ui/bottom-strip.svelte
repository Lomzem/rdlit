<script lang="ts">
  import type { Snippet } from "svelte";
  import { returnFocus } from "./return-focus.ts";

  interface Props {
    isBad?: boolean;
    /** Another number shows the fact again. */
    flash?: number;
    /** How many strips are below it. */
    level?: number;
    fact?: Snippet;
    actions?: Snippet;
    onclose?: (() => void) | undefined;
  }

  let { isBad = false, flash = 0, level = 0, fact, actions, onclose }: Props = $props();
</script>

<div class="strip" style:--level={level} {@attach returnFocus}>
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
    right: var(--strip-end, var(--edge));
    bottom: calc(var(--level) * var(--strip));
    left: var(--inset);
    z-index: 9;
    gap: 22px;
    align-items: flex-start;
    height: var(--strip);
    padding-top: 25px;
    border-top: 1px solid var(--line);
    background: var(--bg);
    /* The marks of the rows stand left of the map. */
    box-shadow: -24px 0 var(--bg);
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
  .actions .close {
    width: 44px;
    font-size: 20px;
    text-align: end;
  }
  @media (width < 720px) {
    .strip {
      flex-wrap: wrap;
      gap: 6px;
      align-content: center;
      padding: 0 0 6px;
      font-size: 14px;
    }
    .fact {
      flex: 1 0 100%;
    }
    .text {
      flex-wrap: wrap;
      gap: 0 15px;
    }
    .actions {
      gap: 8px;
    }
    .text > :global([aria-hidden]:not(:first-child)) {
      display: none;
    }
    .actions :global(button) {
      min-height: 44px;
      padding: 0 2px 0 5px;
    }
    .actions .close:first-child {
      text-align: start;
    }
  }
</style>
