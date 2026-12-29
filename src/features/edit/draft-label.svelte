<script lang="ts">
  import type { Editing } from "./editing.svelte.ts";
  import Others from "./others.svelte";

  interface Props {
    editing: Editing;
    measure: (text: string) => number;
  }

  let { editing, measure }: Props = $props();

  const key = $derived(editing.box?.key);
  const isBand = $derived(key === "address");
  const isNumber = $derived(key === "reset");
  const isStart = $derived(
    key === "name" || key === "field" || key === "displayName" || key === "desc",
  );
</script>

<div role="alert" class="alert">
  {#if editing.error !== undefined}
    <div
      class={[
        "label wrong",
        { band: isBand, bits: key === "bits", start: isStart, number: isNumber },
      ]}
    >
      {editing.error}
    </div>
  {/if}
</div>
<div role="status" class="alert">
  {#if editing.addressNote !== undefined || editing.also.length > 0}
    <div class={["label note", { band: isBand, bits: key === "bits" }]}>
      {#if editing.addressNote !== undefined}
        <span class="address">{editing.addressNote}</span>
      {/if}
      {#if editing.also.length > 0}<Others parts={editing.also} {measure} />{/if}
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
  /*
   * What an address says needs the width of the row above, so it covers the whole text there. The
   * heading of a group is the highest one, and its address ends behind the box. It stops at the
   * ruler, and goes below the box if a line has no place there.
   */
  .band {
    --cover: 46px;
    top: max(calc(var(--header) + var(--ruler)), calc(anchor(top) - 2px - var(--cover)));
    right: calc(anchor(right) - 9px);
    left: anchor(--open-row left);
    display: flex;
    gap: 6px;
    align-items: center;
    width: auto;
    min-height: 21px;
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
  .note.bits {
    right: anchor(--covered right);
    width: auto;
    max-width: none;
  }
  /* A label that would cover the overview goes to the left of it. */
  @position-try --beside-overview {
    left: 8px;
    justify-self: end;
  }
  @media (width < 720px) {
    .band {
      --cover: 58px;
      right: anchor(--open-row right);
    }
    .number {
      right: 22px;
      left: anchor(left);
      justify-self: start;
      position-try-fallbacks: --beside-overview, flip-block;
    }
  }
</style>
