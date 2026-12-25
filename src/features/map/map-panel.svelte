<script lang="ts">
  import type { Snippet } from "svelte";
  import { returnFocus } from "#lib/ui/return-focus.ts";
  import type { MapState } from "./map.svelte.ts";

  interface Props {
    map: MapState;
    label: string;
    /** What the header names. */
    title: Snippet;
    /** The height of the whole body, which scrolls if there is less room. */
    bodyHeight: number;
    /** Whether the body is there. */
    isReady?: boolean;
    /** Whether the body is about an earlier choice. */
    isWaiting?: boolean;
    /** Whether the user applied it, and it has not happened yet. */
    isTaken?: boolean;
    children: Snippet;
    onapply: () => void;
    onclose: () => void;
  }

  let {
    map,
    label,
    title,
    bodyHeight,
    isReady = true,
    isWaiting = false,
    isTaken = false,
    children,
    onapply,
    onclose,
  }: Props = $props();

  const HEADER = 46;
  const EDGE = 8;
  /** The room for two choices. */
  const LEAST = 280;

  const below = $derived(map.host.panelStrips.length * map.frame.strip);

  /** Leaves a few rows of the map above it if there is room, and covers only whole ones below. */
  const place = $derived.by(() => {
    const wanted = HEADER + bodyHeight + 2;
    // The short view above the source has no room, so the panel goes on over the source.
    if (map.host.source === "below") return { top: map.rowEnds[0] ?? 0, height: wanted };
    const view = map.viewHeight - below;
    const limit = view - EDGE;
    const ends = map.rowEnds.filter((end) => end > 0 && end <= limit);
    const least = Math.min(wanted, LEAST);
    const above = map.frame.phone ? 2 : 3;
    const top =
      ends.slice(0, map.height <= 600 ? 1 : above).findLast((end) => limit - end >= least) ?? 0;
    const bottom = Math.min(limit, top + wanted);
    const last = map.rowEnds.some((end) => end > limit) ? view : bottom;
    return { top, height: (ends.find((end) => end >= bottom) ?? last) - top };
  });

  function focusChosen(panel: HTMLElement) {
    const chosen = panel.querySelector<HTMLElement>("[aria-pressed=true]");
    (chosen ?? panel).focus({ preventScroll: true });
  }

  /** The body can come later, and the user can be at a button of the header by then. */
  function focusLater(body: HTMLElement) {
    const panel = body.closest("section");
    if (panel && document.activeElement === panel) focusChosen(panel);
  }
</script>

<section
  class={map.host.source}
  aria-label={label}
  aria-busy={!isReady || isWaiting}
  tabindex="-1"
  style:--panel-top="{place.top}px"
  style:--panel-height="{place.height}px"
  style:--panel-end="{below}px"
  {@attach returnFocus}
  {@attach focusChosen}
>
  <header>
    {@render title()}
    <button class="apply" disabled={!isReady || isTaken} onclick={onapply}>Apply</button>
    <button class="close" aria-label="Close" onclick={onclose}>×</button>
  </header>
  {#if isReady}<div class="body" {@attach focusLater}>{@render children()}</div>{/if}
</section>

<style>
  section {
    --text-inset: 12px;
    display: grid;
    position: absolute;
    top: calc(var(--ruler) + var(--panel-top));
    right: var(--edge);
    left: var(--inset);
    z-index: 10;
    grid-template-rows: 46px minmax(0, 1fr);
    grid-template-columns: minmax(0, 1fr);
    height: var(--panel-height);
    max-height: calc(100% - var(--ruler) - var(--panel-top) - var(--panel-end));
    border: 1px solid var(--line);
    background: var(--pad);
    /* The marks of the rows stand left of the map. */
    box-shadow: -24px 0 var(--bg);
  }
  .beside {
    --name: clamp(222px, 16.4vw, 330px);
    right: calc(var(--edge) + var(--source) + 64px);
  }
  header {
    display: flex;
    gap: 15px;
    align-items: baseline;
    padding-left: var(--text-inset);
    background: var(--hover);
    line-height: 46px;
  }
  header > :global(h2) {
    overflow: hidden;
    font-weight: 500;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .apply {
    margin-left: auto;
    padding: 0 14px;
    color: var(--focus);
  }
  .close {
    width: 44px;
    color: var(--focus);
    font-size: 20px;
    text-align: center;
  }
  section:focus {
    outline: none;
  }
  .body {
    min-height: 0;
    overflow: auto;
    scrollbar-width: none;
  }
  @media (width < 720px) {
    section {
      --text-inset: 8px;
    }
    header {
      gap: 10px;
    }
    header > :global([aria-hidden]) {
      display: none;
    }
    .apply {
      padding: 0 6px;
    }
  }
</style>
