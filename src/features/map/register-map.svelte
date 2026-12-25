<script lang="ts">
  import { addressParts } from "#features/compile";
  import BranchRow from "./branch-row.svelte";
  import Folder from "./folder.svelte";
  import type { MapState } from "./map.svelte.ts";
  import Overview from "./overview.svelte";
  import RegisterRow from "./register-row.svelte";
  import Ruler from "./ruler.svelte";
  import Strip from "./strip.svelte";
  import { numbersOf } from "./strip.ts";

  let { map, reading }: { map: MapState; reading: boolean } = $props();

  let pointed = $state.raw<{ text: string; left: number; top: number }>();

  const sheet = $derived(map.host.sheet);
  const rows = $derived(map.rows);
  const selected = $derived(map.host.selected?.node ?? -1);
  const count = $derived(
    map.hits && sheet
      ? `${map.hits.nodes.length.toLocaleString("en-US")} / ${sheet.registers.toLocaleString("en-US")}`
      : "Register",
  );

  function addressText(address: bigint) {
    return addressParts(address).join("");
  }

  /** Names a field that has no room for its name. */
  function point(event: PointerEvent) {
    const block = event.target instanceof Element ? event.target.closest("[data-short]") : null;
    const row = block?.closest("[data-node]");
    if (!sheet || !block || !row || event.pointerType === "touch") {
      pointed = undefined;
      return;
    }
    const node = Number(row.getAttribute("data-node"));
    const { name, bits, software } = sheet.field(node, Number(block.getAttribute("data-field")));
    const { left, width, top } = block.getBoundingClientRect();
    pointed = {
      text: `${name} [${bits}] ${software}`,
      left: left + width / 2,
      top,
    };
  }
</script>

<svelte:window
  onresize={() => map.resize(innerWidth, innerHeight)}
  onmousedown={() => (map.isPressed = true)}
  onmouseup={() => (map.isPressed = false)}
  ondragend={() => (map.isPressed = false)}
/>

<div
  class={["map", map.host.source]}
  style:--name-size="{map.frame.nameSize}px"
  style:--label-size="{map.frame.labelSize}px"
>
  <div class={["axis", { blank: !rows?.length }]}>
    <span class="count" bind:clientWidth={map.nameWidth}>{count}</span>
    <div bind:clientWidth={map.barWidth}>
      <Ruler width={map.barWidth} numbers={numbersOf(sheet?.msb0 ?? false)} />
    </div>
  </div>
  <div
    class="viewport"
    id="registers"
    role="presentation"
    bind:clientHeight={map.viewHeight}
    onscroll={(event) => {
      map.scrollTop = event.currentTarget.scrollTop;
      pointed = undefined;
    }}
    onpointerover={point}
    onpointerleave={() => (pointed = undefined)}
    {@attach map.attach}
  >
    {#if sheet && rows}
      <div
        class={["canvas", { padded: map.showsStrip || map.host.notice }]}
        style:--height="{rows.height}px"
      >
        {#each map.range as row (`${rows.node(row)}:${rows.elements(row)?.first ?? ""}`)}
          {const node = $derived(rows.node(row))}
          <section style:--top="{rows.top(row)}px" data-node={node}>
            {#if rows.hasFolder(row)}<Folder {map} {sheet} {rows} {row} />{/if}
            {#if rows.elements(row)}
              <BranchRow {map} {sheet} {row} />
            {:else}
              <RegisterRow {map} {sheet} {row} />
            {/if}
          </section>
        {/each}
      </div>
      {#if map.searching && rows.length === 0}<div class="nothing">∅</div>{/if}
    {/if}
  </div>
  <div class="reading" role="status" aria-label={reading ? "Reading" : undefined}>
    {reading ? "◷" : ""}
  </div>
  {#if sheet && rows && rows.height > map.viewHeight && map.host.source !== "below"}
    <div class="rail"><Overview {map} {sheet} {rows} /></div>
  {/if}
  {#if map.showsStrip && sheet}
    <div class="foot">
      {#if map.focused}
        {const [from, to] = $derived([map.focused.from, map.focused.to].map(addressText))}
        <div class="bytes">
          <span>{map.focused.name}</span><span class="interval">{from} – {to}</span>
          {#each map.focused.others as fact (fact)}<span>{fact}</span>{/each}
        </div>
      {:else}
        <Strip {map} {sheet} node={selected} />
      {/if}
    </div>
  {/if}
  {#if pointed}
    <div class="pointed" style:--left="{pointed.left}px" style:--top="{pointed.top}px">
      {pointed.text}
    </div>
  {/if}
</div>

<style>
  .map {
    display: grid;
    position: relative;
    grid-template-rows: var(--ruler) minmax(0, 1fr);
    height: 100%;
    padding: 0 var(--edge) 0 var(--inset);
  }
  .axis {
    display: grid;
    grid-template-columns: var(--name) minmax(0, 1fr);
    align-items: center;
  }
  .axis.blank {
    visibility: hidden;
  }
  .count {
    padding-left: var(--count-gutter, var(--gutter));
    color: var(--quiet);
    font-size: 14px;
  }
  .viewport {
    position: relative;
    min-width: 0;
    margin-left: -8px;
    padding-left: 8px;
    overflow: hidden auto;
    overflow-anchor: none;
    scrollbar-width: none;
  }
  .canvas {
    position: relative;
    height: var(--height);
  }
  .padded {
    box-sizing: content-box;
    padding-bottom: var(--strip);
  }
  section {
    position: absolute;
    inset: var(--top) 0 auto;
  }
  .nothing {
    display: grid;
    height: 45vh;
    place-items: center;
    font-size: 24px;
    font-weight: 600;
  }
  .rail {
    position: absolute;
    top: var(--ruler);
    right: calc(var(--inset) * 0.64);
    bottom: 0;
    width: 39px;
  }
  .reading {
    position: absolute;
    top: 0;
    right: calc(var(--inset) * 0.64);
    width: 39px;
    color: var(--quiet);
    line-height: var(--ruler);
    text-align: center;
  }
  .reading:not(:empty) {
    animation: appear 0s 600ms both;
  }
  @keyframes appear {
    from {
      visibility: hidden;
    }
  }
  .beside {
    --name: clamp(222px, 16.4vw, 330px);
    --name-gap: 7px;
    --gutter: 18px;
    --count-gutter: 23px;
    --offset: 40px;
    --whole-address: 91px;
    --address-size: 12px;
    padding-right: calc(var(--edge) + var(--source) + 64px);
  }
  .beside .rail,
  .beside .reading {
    right: calc(var(--edge) + var(--source) + 7px);
    width: 32px;
  }
  .below {
    grid-template-rows: var(--ruler) var(--peek);
  }
  .foot {
    position: absolute;
    right: var(--edge);
    bottom: 0;
    left: var(--inset);
    z-index: 4;
    height: var(--strip);
    border-top: 1px solid var(--line);
    background: var(--bg);
  }
  .bytes {
    display: flex;
    flex-wrap: wrap;
    gap: 0 30px;
    padding-top: 26px;
    font-size: 15px;
    line-height: 22px;
  }
  .interval {
    font-family: var(--font-number);
  }
  .pointed {
    position: fixed;
    top: var(--top);
    left: clamp(80px, var(--left), calc(100vw - 80px));
    z-index: 30;
    padding: 5px 9px;
    border: 1px solid var(--line);
    background: var(--pad);
    font-size: 14px;
    pointer-events: none;
    transform: translate(-50%, calc(-100% - 4px));
    white-space: nowrap;
  }
  @media (width <= 1160px) {
    .rail,
    .reading {
      width: 32px;
    }
  }
  @media (width <= 1100px) {
    .axis {
      padding-top: 4px;
    }
  }
  @media (width < 720px) {
    .axis {
      padding: 0 0 4px;
      grid-template-columns: minmax(0, 1fr);
    }
    .count {
      height: 0;
      overflow: hidden;
      padding: 0;
    }
    .rail,
    .reading {
      right: 8px;
      width: 12px;
    }
  }
</style>
