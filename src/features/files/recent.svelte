<script lang="ts">
  import { Effect } from "effect";
  import type { DocumentId, Summary } from "#features/documents";
  import { ThumbnailBars } from "#features/map";
  import BottomStrip from "#lib/ui/bottom-strip.svelte";
  import VirtualList from "#lib/ui/virtual-list.svelte";
  import FileStrip from "./file-strip.svelte";
  import { timeOf, type Fact } from "./facts.ts";
  import { RecentFiles } from "./recent-files.svelte.ts";
  import { thumbnailFor } from "./thumbnails.ts";

  interface Props {
    /** What the page tells about the last file. */
    fact: Fact | undefined;
    /** Another number means that the stored documents changed. */
    changes: number;
    onopen: (id: DocumentId, name: string) => void;
    onclose: () => void;
  }

  let { fact, changes, onopen, onclose }: Props = $props();

  const recent = new RecentFiles();
  const hasStrip = $derived(hasPrompt() || fact !== undefined);
  const number = new Intl.NumberFormat("en-US");
  let list = $state<HTMLElement>();

  export function hasPrompt() {
    return recent.asked !== undefined || recent.inUse !== undefined;
  }

  export function step(direction: 1 | -1) {
    if (!list) return false;
    const rows = [...list.querySelectorAll(".row")];
    const at = rows.findIndex((row) => row.contains(document.activeElement));
    const top = list.querySelector(".axis")?.getBoundingClientRect().bottom ?? 0;
    const next =
      at < 0 ? rows.find((row) => row.getBoundingClientRect().bottom > top) : rows[at + direction];
    const file = next?.querySelector<HTMLButtonElement>(".file");
    file?.focus({ preventScroll: true });
    file?.scrollIntoView({ block: "nearest" });
    return true;
  }

  function refresh() {
    if (!document.hidden) Effect.runFork(recent.refresh);
  }

  /** The question stands at the end of the page, and Escape says no. */
  function ask(button: HTMLButtonElement) {
    button.focus();
  }

  export function escape() {
    if (hasPrompt()) recent.keep();
    else onclose();
  }
</script>

<svelte:document onvisibilitychange={refresh} />

{#snippet row(file: Summary)}
  {const { id, name, edited, opened } = $derived(file)}
  {const thumbnail = $derived(thumbnailFor(id))}
  {const time = $derived(timeOf(opened))}
  <div class="row">
    <button
      class="file"
      aria-label={[
        name,
        ...(edited ? ["unsaved"] : []),
        ...(thumbnail ? [`${number.format(thumbnail.registers)} registers`] : []),
        time,
      ].join(", ")}
      onclick={() => onopen(id, name)}
    >
      <span class="name">{name}</span>
      <span class="dot">{edited ? "•" : ""}</span>
      <span class="count">{thumbnail ? number.format(thumbnail.registers) : ""}</span>
      <time datetime={opened.toISOString()}>{time}</time>
      <span class="bars">
        {#if thumbnail}<ThumbnailBars bars={thumbnail.bars} />{/if}
      </span>
    </button>
    <button class="remove" aria-label="Remove {name}" onclick={() => recent.remove(file)}>×</button>
  </div>
{/snippet}

{#key changes}<div hidden {@attach refresh}></div>{/key}
{#if recent.files.length > 0}
  <div class={["recent", { above: hasStrip }]} bind:this={list}>
    <div class="axis">
      <h2 id="recent">Recent files <kbd aria-hidden="true">↑ ↓</kbd></h2>
      <span aria-hidden="true">Registers</span>
    </div>
    <VirtualList
      items={recent.files}
      keyOf={({ id }) => id}
      estimate={130}
      {row}
      labelledby="recent"
    />
  </div>
{/if}
{#if recent.asked}
  <BottomStrip>
    {#snippet fact()}
      <span>{recent.asked?.name}</span> <span aria-hidden="true">·</span> <span>Unsaved edits</span>
    {/snippet}
    {#snippet actions()}
      <button onclick={() => recent.discard()}>Discard</button>
      <button {@attach ask} onclick={() => recent.keep()}>Cancel</button>
    {/snippet}
  </BottomStrip>
{:else if recent.inUse}
  <BottomStrip onclose={() => recent.keep()}>
    {#snippet fact()}
      <span>{recent.inUse?.name}</span> <span aria-hidden="true">·</span>
      <span>Open in another tab</span>
    {/snippet}
  </BottomStrip>
{:else if fact}
  <FileStrip {fact} {onclose} />
{/if}

<style>
  .recent {
    display: grid;
    grid-template-rows: auto minmax(0, 1fr);
    height: 100%;
  }
  .above {
    height: calc(100% - var(--strip));
  }
  .axis {
    display: flex;
    justify-content: space-between;
    align-items: center;
    width: calc(var(--name) - var(--name-gap));
    height: var(--ruler);
    margin: 0 var(--edge) 0 var(--inset);
    background: var(--bg);
    color: var(--quiet);
    font-size: 14px;
  }
  kbd {
    margin-left: 6px;
    font: inherit;
  }
  .row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) var(--edge);
    margin-bottom: 10px;
  }
  .file {
    display: grid;
    grid-template-rows: auto minmax(0, 1fr);
    grid-template-columns: auto minmax(20px, 1fr) auto minmax(0, calc(100% - var(--name)));
    align-items: baseline;
    min-height: 72px;
    padding: 12px 0 12px var(--inset);
  }
  .row:hover,
  .file:focus-visible {
    background: var(--hover);
  }
  .name {
    overflow: hidden;
    font-size: 20px;
    font-weight: 500;
    line-height: 26px;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dot {
    padding-left: 8px;
    color: var(--focus);
    font-size: 18px;
  }
  .count {
    margin-right: var(--name-gap);
    color: var(--quiet);
    font-size: 15px;
  }
  time {
    grid-row: 2;
    grid-column: 1 / span 2;
    color: var(--quiet);
    font-size: 14px;
  }
  .bars {
    grid-row: 1 / span 2;
    grid-column: 4;
    align-self: start;
    min-width: 0;
  }
  .remove {
    justify-self: start;
    align-self: start;
    width: 44px;
    height: 44px;
    margin-top: 3px;
    color: var(--quiet);
    font-size: 20px;
    text-align: center;
    opacity: 0;
  }
  .row:hover .remove,
  .row:focus-within .remove {
    opacity: 1;
  }
  @media (hover: none) {
    .remove {
      opacity: 1;
    }
  }
  @media (width < 720px) {
    .axis {
      width: auto;
    }
    .row {
      margin-bottom: 4px;
    }
    .file {
      grid-template-columns: auto minmax(20px, 1fr) auto;
      gap: 4px 0;
    }
    .name {
      font-size: 16px;
    }
    .count {
      margin-right: 4px;
      font-size: 14px;
    }
    .bars {
      grid-row: 3;
      grid-column: 1 / -1;
    }
    .remove {
      width: 100%;
    }
  }
</style>
