<script lang="ts">
  import { oneLine } from "#features/compile";
  import type { Editing } from "./editing.svelte.ts";

  interface Props {
    editing: Editing;
    /** The pixels for the names of what moves. */
    room: number;
    measure: (text: string) => number;
  }

  let { editing, room, measure }: Props = $props();

  const key = $derived(editing.box?.key);
  const isNumber = $derived(key === "reset");
  const isStart = $derived(key === "name" || key === "field" || key === "desc");
</script>

<div role="alert" class="alert">
  {#if editing.error !== undefined}
    <div class={["label wrong", { bits: key === "bits", start: isStart, number: isNumber }]}>
      {editing.error}
    </div>
  {/if}
</div>
<div role="status" class="alert">
  {#if editing.addressNote !== undefined || editing.also.length > 0}
    <div class={["label note", { start: key === "bits" }]}>
      {#if editing.addressNote !== undefined}
        <span class="address">{editing.addressNote}</span>
      {/if}
      {oneLine(editing.also, room, measure)}
    </div>
  {/if}
</div>

<style>
  .alert {
    display: contents;
  }
  .label {
    position: fixed;
    right: anchor(right);
    bottom: calc(anchor(top) + 2px);
    z-index: 14;
    width: max-content;
    max-width: calc(100vw - 16px);
    padding: 0 5px;
    border: 1px solid var(--line);
    background: var(--pad);
    font-size: 13px;
    line-height: 19px;
    overflow-wrap: anywhere;
    pointer-events: none;
    position-anchor: --draft;
    position-try-fallbacks: flip-block;
  }
  .wrong {
    color: var(--bad);
  }
  .note {
    color: var(--quiet);
    white-space: nowrap;
  }
  .address {
    font-family: var(--font-number);
  }
  .start {
    right: auto;
    left: anchor(left);
  }
  .bits {
    display: grid;
    inset: anchor(top) auto anchor(bottom) calc(anchor(right) + 2px);
    align-content: center;
    max-width: var(--bits-label, 220px);
    padding: 0 6px;
    border: 0;
    background: var(--track);
    line-height: 15px;
  }
  /* A label that would cover the overview goes to the left of it. */
  @position-try --beside-overview {
    left: 8px;
    justify-self: end;
  }
  @media (width < 720px) {
    .number {
      right: 22px;
      left: anchor(left);
      justify-self: start;
      position-try-fallbacks: --beside-overview, flip-block;
    }
  }
</style>
