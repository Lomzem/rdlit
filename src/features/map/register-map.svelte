<script lang="ts">
  import { addressParts } from "#features/compile";
  import { CommandStrip } from "#features/arrange";
  import AddRegister from "./add-register.svelte";
  import FolderPicker from "./folder-picker.svelte";
  import type { MapState } from "./map.svelte.ts";
  import Overview from "./overview.svelte";
  import RegisterRow from "./register-row.svelte";
  import Row from "./row.svelte";
  import Ruler from "./ruler.svelte";
  import Strip from "./strip.svelte";
  import { numbersOf } from "./strip.ts";

  let { map, reading }: { map: MapState; reading: boolean } = $props();

  let pointed = $state.raw<{
    rows: object;
    detail: boolean;
    text: string;
    left: number;
    top: number;
  }>();

  const sheet = $derived(map.host.sheet);
  const rows = $derived(map.rows);
  const selected = $derived(map.host.selected?.node ?? -1);
  const { arranging, source } = $derived(map.host);
  const adding = $derived(map.adding);
  const isMoving = $derived(arranging.prompt?.kind === "folder");
  const heading = $derived(
    isMoving
      ? `Group ${arranging.chosen.length} register${arranging.chosen.length === 1 ? "" : "s"}`
      : undefined,
  );
  const fold = $derived(map.hasCollapsed ? "Expand all" : "Collapse all");
  const count = $derived(
    map.hits && sheet
      ? `${map.hits.nodes.length.toLocaleString("en-US")} / ${sheet.registers.toLocaleString("en-US")}`
      : "Register",
  );

  function addressText(address: bigint) {
    return addressParts(address).join("");
  }

  const HOLD = 500;
  let holding: ReturnType<typeof setTimeout> | undefined;

  function nodeAt({ target }: Event) {
    const row = target instanceof Element ? target.closest("[data-node]") : null;
    return row ? Number(row.getAttribute("data-node")) : -1;
  }

  /** A touch has no key and no hover, so a long one chooses the register. */
  function press(event: PointerEvent) {
    clearTimeout(holding);
    map.isHeld = false;
    map.isTouch = event.pointerType === "touch";
    const isRow = event.target instanceof Element && event.target.closest(".row.target") !== null;
    if (!map.isTouch || !map.canArrange || !isRow) return;
    const node = nodeAt(event);
    holding = setTimeout(() => {
      map.isHeld = true;
      arranging.pick(node);
    }, HOLD);
  }

  function release() {
    clearTimeout(holding);
  }

  function drag(event: DragEvent) {
    const node = nodeAt(event);
    if (!sheet || node < 0 || map.isTouch || !(event.target instanceof Element)) {
      event.preventDefault();
      return;
    }
    const isFolder = event.target.closest("h2") !== null;
    if (isFolder) arranging.dragFolder(node);
    else arranging.dragRegister(node);
    event.dataTransfer?.setData("text/plain", isFolder ? sheet.folder(node) : sheet.name(node));
    if (event.dataTransfer) event.dataTransfer.effectAllowed = "move";
  }

  function dragOver(event: DragEvent) {
    if (arranging.dragOver(nodeAt(event))) event.preventDefault();
  }

  function drop(event: DragEvent) {
    if (arranging.prompt?.kind !== "drag") return;
    event.preventDefault();
    arranging.drop();
  }

  /** Names a field that has no room for its name. */
  function point(event: PointerEvent) {
    const block =
      event.target instanceof Element ? event.target.closest("[data-field][data-short]") : null;
    const row = block?.closest("[data-node]");
    if (!sheet || !rows || !block || !row || event.pointerType === "touch") {
      pointed = undefined;
      return;
    }
    const node = Number(row.getAttribute("data-node"));
    const { name, bits, software } = sheet.field(node, Number(block.getAttribute("data-field")));
    const { left, width, top } = block.getBoundingClientRect();
    pointed = {
      rows,
      detail: map.detail,
      text: `${name} [${bits}] ${software}`,
      left: left + width / 2,
      top,
    };
  }
</script>

<svelte:window
  onmousedown={({ target }) => {
    map.isPressed = true;
    const isCommand = target instanceof Element && target.closest("[data-keeps-draft]") !== null;
    if (!isCommand) arranging.forget();
  }}
  onmouseup={() => (map.isPressed = false)}
  ondragend={() => {
    map.isPressed = false;
    arranging.endDrag();
  }}
/>

<div
  class={[
    "map",
    source,
    {
      detail: map.detail,
      catalog: map.catalog,
      moving: isMoving,
      anchored: map.atAxis,
      picking: arranging.isPicking || arranging.chosen.length > 0,
    },
  ]}
  style:--name-size="{map.nameSize}px"
  style:--open-size="{map.frame.openSize}px"
  style:--label-size="{map.frame.labelSize}px"
  {@attach map.keepAboveStrips}
  {@attach source === "below" ? undefined : map.resumeInspection}
>
  {#if !map.detail}
    <div class={["axis", { blank: !sheet && !isMoving }]}>
      <div bind:clientWidth={map.nameWidth}>
        {#if map.catalog}<h1>Registers</h1>{/if}
        <div class="count">
          {#if heading || map.searching}
            <span>{heading ?? count}</span>
          {:else if sheet && rows?.length && source !== "below"}
            <button
              class="fold"
              id="fold-all"
              data-keeps-draft
              title={fold}
              aria-label={fold}
              disabled={arranging.hasQuestion}
              onclick={() => (map.hasCollapsed ? map.expandAll() : map.collapseAll())}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                <path
                  d={map.hasCollapsed ? "m4 6 4-4 4 4m-8 4 4 4 4-4" : "m4 2 4 4 4-4m-8 12 4-4 4 4"}
                />
              </svg>
              <span>{fold}</span>
            </button>
            {#if map.canArrange}
              <button
                class="group"
                id="group-registers"
                title="Select registers to group"
                aria-label="Group registers"
                aria-pressed={arranging.isPicking || arranging.chosen.length > 0}
                disabled={arranging.hasQuestion}
                data-keeps-draft
                onclick={() => map.beginGroup()}
              >
                Group
              </button>
            {/if}
          {/if}
          {#if sheet && (rows?.length || map.searching) && map.canArrange && !isMoving}
            <button
              id="add-register"
              class="add"
              aria-label="+ Register"
              aria-keyshortcuts="N"
              title="Add register (N)"
              disabled={arranging.hasQuestion}
              onclick={() => map.startInsertion("axis")}
            >
              + Register
            </button>
          {/if}
        </div>
      </div>
      <div bind:clientWidth={map.barWidth}>
        {#if !map.catalog}
          <Ruler width={map.barWidth} numbers={numbersOf(sheet?.msb0 ?? false)} />
        {/if}
      </div>
    </div>
    {#if adding && map.atAxis}
      <AddRegister {map} prompt={adding} />
    {/if}
  {/if}
  {#key map.detail}
    <div
      class="viewport"
      id="registers"
      style:--map-strips={map.stripCount}
      role="presentation"
      inert={isMoving}
      aria-hidden={isMoving}
      bind:clientHeight={map.viewHeight}
      onkeydown={map.page}
      onscroll={(event) => {
        if (!map.detail) map.scrollTop = event.currentTarget.scrollTop;
        pointed = undefined;
      }}
      onfocusin={(event) => map.followFocus(event)}
      onfocusout={(event) => map.leaveFocus(event)}
      onpointerover={point}
      onpointerdown={press}
      onpointerup={release}
      onpointercancel={release}
      onpointermove={release}
      oncontextmenu={(event) => map.isHeld && event.preventDefault()}
      ondragstart={drag}
      ondragover={dragOver}
      ondrop={drop}
      onpointerleave={() => (pointed = undefined)}
      {@attach map.attach}
    >
      {#if sheet && map.detail}
        <div class="register" data-node={selected}>
          <RegisterRow {map} {sheet} row={map.selectedRow} />
        </div>
      {:else if sheet && rows}
        <div
          class={["canvas", { adding: adding && !map.atAxis }]}
          style:--map-height="{rows.height}px"
          style:--map-top="{rows.insertTop}px"
          style:--map-strips={map.stripCount}
        >
          {#if adding && !map.atAxis}
            <div class="insertion" style:--map-top="{rows.insertTop}px">
              <AddRegister {map} prompt={adding} />
            </div>
          {/if}
          {#each map.range as row (`${rows.node(row)}:${rows.elements(row)?.first ?? ""}`)}
            {const node = $derived(rows.node(row))}
            <section style:--map-top="{rows.top(row)}px" data-node={node}>
              <Row {map} {sheet} {rows} {row} />
            </section>
          {/each}
        </div>
        {#if map.searching && rows.length === 0 && !adding}
          <div class="nothing">∅</div>
        {:else if rows.length === 0 && map.canArrange && !adding}
          <button
            class="first"
            id="add-register"
            aria-keyshortcuts="N"
            title="Add register (N)"
            onclick={() => map.startInsertion("axis")}
          >
            + Register
          </button>
        {/if}
      {/if}
    </div>
  {/key}
  <div class="reading" role="status" aria-label={reading ? "Reading" : undefined}>
    {reading ? "◷" : ""}
  </div>
  {#if
    !map.detail &&
    sheet &&
    rows?.length &&
    rows.height > map.viewHeight &&
    source !== "below" &&
    !isMoving
  }
    <div class="rail" style:--map-top="{map.atAxis ? map.insertHeight : 0}px">
      <Overview {map} {sheet} {rows} />
    </div>
  {/if}
  {#if isMoving && sheet}<FolderPicker {map} {sheet} />{/if}
  {#if map.showsStrip && sheet}
    <div class={["foot", { command: arranging.hasStrip }]} style:--map-strips={map.stripCount}>
      {#if arranging.hasStrip}
        <CommandStrip
          {arranging}
          nameOf={(node) => sheet.name(node)}
          onundo={() => map.host.undo()}
          oncancel={() => map.cancelCommand()}
          measure={map.measureFact}
        />
      {:else if map.focused}
        {const [from, to] = $derived([map.focused.from, map.focused.to].map(addressText))}
        <div class="bytes">
          <span>{map.focused.name}</span><span class="interval">{from} – {to}</span>
          {#each map.focused.others as fact, index (index)}<span>{fact}</span>{/each}
        </div>
      {:else}
        <Strip {map} {sheet} node={selected} />
      {/if}
    </div>
  {/if}
  {#if pointed && pointed.rows === rows && pointed.detail === map.detail}
    <div class="pointed" style:--left="{pointed.left}px" style:--top="{pointed.top}px">
      {pointed.text}
    </div>
  {/if}
</div>

<style>
  @property --map-height {
    syntax: "<length>";
    inherits: false;
    initial-value: 0px;
  }
  @property --map-top {
    syntax: "<length>";
    inherits: false;
    initial-value: 0px;
  }
  @property --map-strips {
    syntax: "<number>";
    inherits: false;
    initial-value: 0;
  }
  .map {
    --margin: 24px;
    --editor-width: 1000px;
    display: grid;
    position: relative;
    grid-template-rows: var(--ruler) minmax(0, 1fr);
    height: 100%;
    padding: 0 var(--edge) 0 var(--inset);
  }
  .catalog {
    --name: 60%;
    --axis-center: clamp(40px, 6vh, 56px);
    --ruler: calc(2 * var(--axis-center));
    --left: max(var(--inset), (100% - var(--editor-width)) / 2);
    --end: max(var(--edge), (100% - var(--editor-width)) / 2);
    padding-inline: var(--left) var(--end);
  }
  .catalog .axis {
    position: relative;
    grid-template-columns: var(--name) minmax(0, 1fr) 36px;
  }
  h1 {
    font-size: 29px;
    font-weight: 600;
    letter-spacing: -0.03em;
  }
  .catalog .count {
    position: absolute;
    right: 0;
    top: 50%;
    transform: translateY(-50%);
    gap: 16px;
    padding: 0;
    font-size: 15px;
  }
  .catalog .add {
    height: 40px;
    padding: 0 15px;
    border: 1px solid var(--line);
  }
  @media (width >= 720px) {
    /* Leave the button in place and bring the draft up to its lower edge. */
    .catalog.anchored {
      --ruler: calc(var(--axis-center) + 20px + 12px);
    }
    .catalog.anchored .axis {
      height: 40px;
      align-self: end;
      margin-bottom: 12px;
    }
  }
  .catalog .fold {
    font-size: 14px;
  }
  .catalog .rail {
    right: calc(var(--end) - 58px);
  }
  .catalog .foot:not(.command) {
    left: var(--left);
    right: var(--end);
    --name: min(38%, 340px);
  }
  .detail {
    grid-template-rows: minmax(0, max-content) auto;
    align-content: start;
    grid-template-columns: minmax(0, 1fr);
    padding-right: var(--inset);
  }
  .detail .viewport {
    margin: 0;
    padding: 0;
    /* Keep the focus outline clear of the viewport edge after a reveal. */
    scroll-padding-top: 8px;
    scrollbar-width: thin;
  }
  .register,
  .detail .foot {
    width: min(100%, var(--editor-width));
    margin: 0 auto;
  }
  .detail .command {
    grid-column: 1 / -1;
    inset-inline: 0;
  }
  .register {
    padding: clamp(12px, 3.5vh, 36px) 0 20px;
  }
  .detail:has(.foot:not(.command)) .viewport {
    scroll-padding-bottom: 8px;
  }
  .detail .foot:not(.command) {
    position: relative;
    inset: auto;
    height: auto;
    box-shadow: none;
  }
  .detail .foot::before {
    display: none;
  }
  .detail:has(.command) .viewport,
  .detail:not(:has(.foot)) .viewport {
    padding-bottom: calc(var(--map-strips) * var(--strip));
  }
  .anchored {
    grid-template-rows: var(--ruler) auto minmax(0, 1fr);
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
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding-right: var(--name-gap);
    color: var(--quiet);
    font-size: 14px;
  }
  .fold,
  .group {
    display: flex;
    align-items: center;
    gap: 5px;
    height: 32px;
    white-space: nowrap;
    padding-inline: 5px;
  }
  .fold svg {
    fill: none;
    stroke: currentColor;
    stroke-width: 1.6;
  }
  .count button:hover:not(:disabled),
  .first:hover {
    background: var(--hover);
  }
  .count button:focus-visible,
  .group[aria-pressed="true"] {
    color: var(--focus);
  }
  .group {
    color: var(--fg);
    font-weight: 500;
  }
  .picking :global(section > button[aria-pressed][tabindex="-1"]) {
    visibility: visible;
  }
  .add {
    height: 32px;
    padding: 0 10px;
    color: var(--fg);
    font-weight: 500;
    white-space: nowrap;
  }
  .beside .fold span {
    display: none;
  }
  .viewport {
    position: relative;
    min-width: 0;
    margin-left: calc(-1 * var(--margin));
    padding-left: var(--margin);
    overflow: hidden auto;
    scroll-padding-bottom: calc(var(--map-strips) * var(--strip));
    overflow-anchor: none;
    scrollbar-width: none;
  }
  .canvas {
    box-sizing: content-box;
    position: relative;
    height: var(--map-height);
    padding-bottom: calc(var(--map-strips) * var(--strip));
  }
  .insertion,
  section {
    position: absolute;
    inset: var(--map-top) 0 auto;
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
    top: calc(var(--ruler) + var(--map-top));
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
    --list-end: calc(var(--edge) + var(--source) + 64px);
    padding-right: var(--list-end);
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
    /* The marks of the rows stand left of the map. */
    box-shadow: calc(-1 * var(--margin)) 0 var(--bg);
  }
  /* The rows reach further to the left than the strip. */
  .foot::before {
    position: absolute;
    inset: -1px 100% 0 calc(-1 * var(--margin));
    background: var(--bg);
    content: "";
  }
  .command {
    bottom: calc((var(--map-strips) - 1) * var(--strip));
    z-index: 10;
  }
  .first {
    height: 44px;
    padding: 0 16px;
    color: var(--fg);
    font-size: 16px;
    font-weight: 600;
    outline-offset: -4px;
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
    .catalog .rail {
      right: calc(var(--end) - 49px);
    }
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
    .map {
      --margin: 8px;
    }
    .catalog {
      --name: 100%;
      --ruler: clamp(60px, 10vh, 76px);
    }
    .catalog .axis {
      grid-template-columns: minmax(0, 1fr);
      padding: 0;
    }
    .catalog h1 {
      font-size: 22px;
    }
    .catalog .axis > div:last-child {
      position: absolute;
      width: 100%;
    }
    .catalog .count {
      height: 44px;
      gap: 2px;
      font-size: 14px;
    }
    .catalog .add {
      padding: 0 8px;
      height: 44px;
      font-size: 14px;
      font-weight: 500;
    }
    .catalog .fold span {
      display: none;
    }
    .catalog .rail {
      right: 8px;
    }
    .anchored:not(.catalog) {
      grid-template-rows: auto var(--ruler) minmax(0, 1fr);
    }
    .anchored:not(.catalog) .axis {
      grid-row: 2;
    }
    .canvas.adding {
      min-height: calc(var(--map-top) + 100%);
    }
    .moving .axis > div:last-child {
      display: none;
    }
    .axis {
      padding: 0 0 4px;
      grid-template-columns: minmax(0, 1fr);
    }
    .count {
      height: 0;
      padding: 0;
    }
    .map:not(.moving, .catalog) .count span {
      display: none;
    }
    .map:not(.moving, .catalog) .count {
      position: absolute;
      bottom: 100%;
      right: var(--inset);
      height: 44px;
    }
    .fold,
    .group,
    .add {
      justify-content: center;
      min-width: 44px;
      height: 44px;
      padding-inline: 6px;
    }
    .add {
      font-size: 15px;
      font-weight: 600;
    }
    .moving .count {
      height: auto;
      padding-left: 18px;
    }
    .rail,
    .reading {
      right: 8px;
      width: 12px;
    }
  }
</style>
