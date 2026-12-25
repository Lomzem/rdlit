<script lang="ts">
  import { hasNumber, rulerStep } from "./strip.ts";

  /** `low` is the number of the last bit. */
  let { width, low = 0 }: { width: number; low?: number } = $props();

  const step = $derived(rulerStep(width / 32));
</script>

<div class={["ruler", { wide: step === 1 }]} aria-hidden="true">
  {#each { length: 32 }, index (index)}
    {const bit = $derived(low + 31 - index)}
    <span>{hasNumber(bit, step) ? bit : ""}</span>
  {/each}
</div>

<style>
  .ruler {
    display: grid;
    grid-template-columns: repeat(32, minmax(0, 1fr));
    align-items: center;
    overflow: clip;
    color: var(--quiet);
    font-size: 13px;
    text-align: center;
    white-space: nowrap;
  }
  .ruler:not(.wide) span:first-child {
    justify-self: start;
  }
  .ruler:not(.wide) span:last-child {
    justify-self: end;
  }
  @media (width < 720px) {
    .ruler {
      font-size: 12px;
    }
  }
</style>
