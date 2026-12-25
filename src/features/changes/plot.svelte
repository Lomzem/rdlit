<script lang="ts">
  import type { Plot } from "./plot.ts";

  interface Props {
    plot: Plot;
    /** The text on the free part of the strip, and its column. */
    fact?: string;
    column?: number;
    /** A line of a few pixels, for a group of registers. */
    isSample?: boolean;
  }

  let { plot, fact = "", column, isSample = false }: Props = $props();

  const isLine = $derived(plot.isWhole && column === undefined);
</script>

<span
  class={[
    "plot",
    { line: isLine, sample: isSample, blank: column !== undefined && plot.marks.length === 0 },
  ]}
  style:--columns={plot.columns}
  aria-hidden="true"
>
  {#each plot.marks as { column: from, bits, isGone }, index (index)}
    <i class={{ gone: isGone }} style:--from={from} style:--bits={bits}></i>
  {/each}
  {#if column !== undefined}<span class="fact" style:--from={column}>{fact}</span>{/if}
</span>

<style>
  .plot {
    display: grid;
    position: relative;
    grid-template-columns: repeat(var(--columns), minmax(0, 1fr));
    align-items: center;
    height: 26px;
    min-width: 0;
  }
  .plot::before {
    position: absolute;
    inset: 11px 0;
    background: var(--track);
    content: "";
  }
  .blank::before {
    display: none;
  }
  .line::before {
    inset: 12px 0;
    background: var(--bit-edge);
  }
  .line::after {
    position: absolute;
    inset: 4px 0;
    border-inline: 2px solid var(--bit-edge);
    content: "";
  }
  i {
    position: relative;
    grid-row: 1;
    grid-column: var(--from) / span var(--bits);
    height: 18px;
    background: var(--bit);
    box-shadow: inset 0 0 0 1px var(--bit-edge);
  }
  .gone {
    overflow: hidden;
    border: 1.5px solid var(--bit-edge);
    box-shadow: none;
    background: linear-gradient(
      to bottom right,
      var(--surface, var(--bg)) 46%,
      var(--bit-edge) 47% 53%,
      var(--surface, var(--bg)) 54%
    );
  }
  .fact {
    position: relative;
    z-index: 1;
    grid-row: 1;
    grid-column: var(--from) / -1;
    justify-self: start;
    padding: 0 10px;
    background: var(--surface, var(--bg));
    color: var(--quiet);
    font-size: 14px;
    line-height: 26px;
    white-space: nowrap;
  }
  .sample {
    height: 3px;
  }
  .sample::before {
    inset: 0;
  }
  .sample.line::before {
    background: var(--quiet);
  }
  .sample::after {
    display: none;
  }
  .sample i {
    height: 3px;
    border: 0;
    background: light-dark(var(--bit), var(--quiet));
    box-shadow: inset 0 0 0 1px light-dark(var(--bit-edge), var(--quiet));
  }
  @media (width < 720px) {
    .fact {
      padding: 0 8px;
      font-size: 13px;
    }
  }
</style>
