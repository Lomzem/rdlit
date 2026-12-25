<script lang="ts">
  import type { Sheet } from "#features/compile";
  import type { MapState } from "./map.svelte.ts";
  import type { Rows } from "./rows.ts";
  import { blocksOf, wordsOf } from "./strip.ts";

  let { map, sheet, rows }: { map: MapState; sheet: Sheet; rows: Rows } = $props();

  const PIXELS_PER_SAMPLE = 5;

  const samples = $derived.by(() => {
    const count = Math.min(
      rows.length,
      Math.max(1, Math.floor(map.viewHeight / PIXELS_PER_SAMPLE)),
    );
    return Array.from({ length: count }, (_, index) => {
      const row = Math.floor((index * rows.length) / count);
      return { top: index / count, node: rows.elements(row) ? undefined : rows.node(row) };
    });
  });
  const view = $derived.by(() => {
    const first = rows.at(map.scrollTop);
    const last = rows.at(map.scrollTop + map.viewHeight);
    return { top: first / rows.length, height: (last - first + 1) / rows.length };
  });

  /** One path for each colour. Hundreds of samples would else be thousands of elements. */
  const paths = $derived.by(() => {
    const drawn = { track: "", bit: "", read: "" };
    for (const { top, node } of samples) {
      if (node === undefined) continue;
      const y = (top * map.viewHeight).toFixed(1);
      const [word] = wordsOf(sheet.width(node)).toReversed();
      if (!word) continue;
      drawn.track += `M0 ${y}h32v4h-32z`;
      const fields = sheet.fields(node);
      for (const { field, column, bits } of blocksOf(fields, word)) {
        const access = fields[field]?.access;
        drawn[access === "read" ? "read" : "bit"] += `M${column - 1} ${y}h${bits}v4h-${bits}z`;
      }
    }
    return drawn;
  });
</script>

<div class="overview" aria-hidden="true">
  <svg viewBox="0 0 32 {map.viewHeight}" preserveAspectRatio="none">
    <path class="track" d={paths.track} />
    <path class="bit" d={paths.bit} />
    <path class="read" d={paths.read} />
  </svg>
  <span class="view" style:--top={view.top} style:--height={view.height}></span>
</div>

<style>
  .overview {
    position: relative;
    width: 100%;
    height: 100%;
  }
  svg {
    width: 100%;
    height: 100%;
  }
  path {
    fill: light-dark(var(--fill), color-mix(in srgb, var(--fill) 56%, transparent));
    stroke: light-dark(var(--stroke, transparent), transparent);
    vector-effect: non-scaling-stroke;
  }
  .track {
    --fill: var(--track);
  }
  .bit {
    --fill: var(--bit);
    --stroke: var(--bit-edge);
  }
  .read {
    --fill: var(--read);
    --stroke: var(--read-edge);
  }
  .view {
    position: absolute;
    inset: calc(var(--top) * 100%) 0 auto;
    height: calc(var(--height) * 100%);
    min-height: 4px;
    outline: 1px solid var(--quiet);
  }
</style>
