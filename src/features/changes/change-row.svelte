<script lang="ts">
  import type { Comparison } from "#features/compile";
  import { SIGNS } from "#features/map";
  import type { Changes } from "./changes.svelte.ts";
  import Details from "./details.svelte";
  import LayoutPair from "./layout-pair.svelte";
  import Plot from "./plot.svelte";
  import { factColumn, kindOf, middleShort, plotOf } from "./plot.ts";

  interface Props {
    changes: Changes;
    comparison: Comparison;
    row: number;
  }

  let { changes, comparison, row }: Props = $props();

  const review = $derived(changes.review);
  const changed = $derived(comparison.row(row));
  const regions = $derived(comparison.regions(changed));
  const plot = $derived(plotOf(changed, regions));
  const lead = $derived(changed.differences[0]);
  const isOpen = $derived(review.openRow === row);
  /** What the strip says beside its marks. */
  const fact = $derived.by(() => {
    if (!lead) return "";
    const isLone = lead.before < 0 !== lead.after < 0;
    if (isLone) return comparison.fieldOf(changed, lead)?.name ?? "";
    if (lead.label === "Added") return lead.now;
    return lead.label === "Removed" ? lead.old : `${lead.old} → ${lead.now}`;
  });
  const column = $derived(factColumn(plot, review.measureFact(fact), review.barWidth));
  const name = $derived(
    middleShort(changed.name, review.nameWidth - (review.phone ? 130 : 152), review.measureName),
  );
  const sign = $derived(SIGNS[lead?.severity ?? "ordinary"]);
  const kind = $derived.by(() => {
    const more = changed.differences.length - 1;
    return `${lead ? kindOf(lead) : ""}${more > 0 ? ` +${more}` : ""}`;
  });
  const label = $derived.by(() => {
    const kinds = changed.differences.map((difference) => {
      const field = comparison.fieldOf(changed, difference);
      return field ? `${kindOf(difference)} ${field.name}` : kindOf(difference);
    });
    const bits = regions.map(
      ({ msb, lsb, isGone }) => `${isGone ? "former " : ""}bits ${msb}:${lsb}`,
    );
    const severity = lead?.severity === "ordinary" ? [] : [lead?.severity];
    return [changed.name, ...severity, ...new Set(kinds), ...bits, fact].join(", ");
  });

  function click() {
    void review.toggle(review.list.placeOf(row));
  }
</script>

<div class={["head", { open: isOpen }]}>
  <button
    class={["row", lead?.severity]}
    id="change-{row}"
    title={changed.name}
    aria-label={label}
    aria-expanded={isOpen}
    onclick={click}
    onfocus={() => review.focus(review.list.placeOf(row))}
  >
    <span class="identity">
      <span class="sign" aria-hidden="true">{sign}</span>
      <span class="name">{name}</span>
      <span class="kind">{isOpen ? "" : kind}</span>
    </span>
    {#if isOpen}
      <LayoutPair {comparison} {changed} />
    {:else}
      <Plot {plot} {fact} {column} />
    {/if}
  </button>
  {#if isOpen && changed.after >= 0}
    <button
      class="go"
      aria-label="Open register {changed.name}"
      onclick={() => changes.openRegister(row)}
    >
      Open ↗
    </button>
  {/if}
</div>
{#if isOpen}
  <div class="details" bind:clientHeight={review.detailsHeight}>
    <Details {changes} {comparison} {changed} {row} />
  </div>
{/if}

<style>
  .head {
    position: relative;
  }
  .row {
    display: grid;
    grid-template-columns: var(--name) minmax(0, 1fr);
    align-items: center;
    width: 100%;
    height: 61px;
    font-size: 17px;
  }
  .row:focus-visible,
  .row:hover {
    --surface: var(--hover);
    outline: none;
    background: var(--hover);
  }
  .open,
  .details {
    background: var(--pad);
  }
  .row:focus-visible .name {
    text-decoration: underline;
    text-underline-offset: 4px;
  }
  .identity {
    display: grid;
    grid-template-columns: 23px minmax(0, 1fr) auto;
    align-items: baseline;
    padding-right: 26px;
  }
  .sign {
    color: var(--change);
    font-size: 14px;
  }
  .breaking .sign,
  .unknown .sign {
    color: var(--bad);
  }
  .ordinary {
    color: var(--quiet);
  }
  .open .row {
    color: var(--fg);
  }
  .name {
    overflow: hidden;
    white-space: nowrap;
  }
  .kind {
    padding-left: 8px;
    color: var(--quiet);
    font-size: 14px;
    text-align: right;
  }
  .go {
    position: absolute;
    top: 0;
    left: calc(var(--name) - 102px);
    width: 76px;
    height: 61px;
    color: var(--focus);
    font-size: 15px;
    text-align: right;
  }
  @media (width <= 1160px) {
    .row {
      font-size: 15px;
    }
    .identity {
      padding-right: 14px;
    }
    .go {
      left: calc(var(--name) - 90px);
    }
  }
  @media (width < 720px) {
    .row {
      grid-template-rows: 36px 32px;
      grid-template-columns: minmax(0, 1fr);
      align-content: center;
      height: 74px;
    }
    .identity {
      grid-template-columns: 21px minmax(0, 1fr) auto;
      padding: 0 2px;
    }
    .kind {
      font-size: 13px;
    }
    .go {
      right: 2px;
      left: auto;
      height: 44px;
      font-size: 14px;
    }
  }
</style>
