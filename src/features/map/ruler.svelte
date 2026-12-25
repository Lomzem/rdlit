<script lang="ts">
  import { hasNumber, rulerStep, type Numbers } from "./strip.ts";

  interface Props {
    width: number;
    numbers: Numbers;
    /** The columns that have a bit, if the ruler belongs to one strip. */
    column?: number;
    bits?: number;
  }

  let { width, numbers, column = 1, bits = 32 }: Props = $props();

  const step = $derived(rulerStep(width / 32));
</script>

<div class={["ruler", { wide: step === 1 }]} aria-hidden="true">
  {#each { length: 32 }, index (index)}
    {const bit = $derived(numbers.first + numbers.step * index)}
    {const isUsed = $derived(index + 1 >= column && index + 1 < column + bits)}
    <span>{isUsed && hasNumber(bit, step) ? bit : ""}</span>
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
