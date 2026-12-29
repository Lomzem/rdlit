<script lang="ts">
  import type { Sheet } from "#features/compile";
  import { SIGNS } from "./change-marks.ts";
  import type { MapState } from "./map.svelte.ts";
  import type { Rows } from "./rows.ts";
  import { blocksOf, wordsOf } from "./strip.ts";

  let { map, sheet, rows }: { map: MapState; sheet: Sheet; rows: Rows } = $props();

  const PIXELS_PER_SAMPLE = 5;
  const PIXELS_PER_SIGN = 14;
  const PIXELS_PER_SIGN_PHONE = 24;

  const samples = $derived.by(() => {
    const count = Math.min(
      rows.length,
      Math.max(1, Math.floor(map.viewHeight / PIXELS_PER_SAMPLE)),
    );
    return Array.from({ length: count }, (_, index) => {
      const row = Math.floor((index * rows.length) / count);
      return {
        top: index / count,
        node: rows.elements(row) || rows.isCollapsed(row) ? undefined : rows.node(row),
      };
    });
  });
  const view = $derived.by(() => {
    const first = rows.at(map.scrollTop);
    const last = rows.at(map.scrollTop + map.viewHeight);
    return { top: first / rows.length, height: (last - first + 1) / rows.length };
  });

  /** The changed registers, and those that another compiler has in another way. */
  const signs = $derived.by(() => {
    const different = sheet.different.filter(
      (node) => (map.otherAddressOf(node) ?? sheet.notes(node)[0]) !== undefined,
    );
    const distance = map.frame.phone ? PIXELS_PER_SIGN_PHONE : PIXELS_PER_SIGN;
    return map.marks?.overview(rows, map.viewHeight, distance, different) ?? [];
  });

  /** The registers that change with the value that has the focus. */
  const uses = $derived.by(() => {
    const fields = map.shared?.uses;
    if (!fields || fields.length < 2) return "";
    const lines = new Set<number>();
    const height = map.viewHeight;
    let first: number | undefined;
    let several = false;
    for (const { node } of fields) {
      first ??= node;
      if (first !== node) several = true;
      const row = rows.of(node);
      if (row >= 0) lines.add(Math.round((row / rows.length) * height));
    }
    if (!several) return "";
    return [...lines].map((y) => `M0 ${y}h32v3h-32z`).join("");
  });

  /** One path for each colour. Hundreds of samples would else be thousands of elements. */
  const paths = $derived.by(() => {
    const drawn = { track: "", bit: "", read: "" };
    for (const { top, node } of samples) {
      if (node === undefined) continue;
      const y = (top * map.viewHeight).toFixed(1);
      const word = wordsOf(sheet.width(node), sheet.isMsb0(node)).at(-1);
      if (!word) continue;
      drawn.track += `M0 ${y}h32v4h-32z`;
      const fields = sheet.fields(node);
      for (const { field, column, bits } of blocksOf(fields, word)) {
        const access = fields[field]?.access;
        drawn[access === "read" || access === "none" ? "read" : "bit"] +=
          `M${column - 1} ${y}h${bits}v4h-${bits}z`;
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
    <path class="use" d={uses} />
  </svg>
  <span class="view" style:--top={view.top} style:--height={view.height}></span>
  {#each signs as { node, sign, top } (node)}
    <button
      class={[
        "mark",
        {
          change: sign === SIGNS.ordinary,
          strict: sign === SIGNS.breaking || sign === SIGNS.unknown,
        },
      ]}
      style:--top="{top}px"
      tabindex="-1"
      title={[sheet.path(node), map.marks?.of(node)?.text].filter(Boolean).join(" · ")}
      onclick={() => map.goTo({ node, field: -1 })}
    >
      {sign}
    </button>
  {/each}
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
  .use {
    --fill: var(--focus);
    --stroke: var(--focus);
    opacity: 0.7;
  }
  .mark {
    position: absolute;
    top: var(--top);
    left: -20px;
    width: calc(100% + 22px);
    height: 14px;
    color: var(--quiet);
    font-size: 13px;
    line-height: 14px;
    text-align: left;
    transform: translateY(-50%);
  }
  .change {
    color: var(--change);
    font-size: 12px;
  }
  .strict {
    color: var(--bad);
    font-size: 14px;
  }
  .view {
    position: absolute;
    inset: calc(var(--top) * 100%) 0 auto;
    height: calc(var(--height) * 100%);
    min-height: 4px;
    outline: 1px solid var(--quiet);
  }
  @media (width < 720px) {
    .mark {
      left: -16px;
      width: 31px;
      font-size: 11px;
    }
  }
</style>
