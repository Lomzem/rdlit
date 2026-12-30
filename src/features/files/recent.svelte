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
      <span class="title">
        <span class="name" title={name}>{name}</span>
        {#if edited}<span class="dot">•</span>{/if}
      </span>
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
      estimate={82}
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
    --columns: minmax(0, 1fr) 88px minmax(0, 36%);
    display: grid;
    grid-template-rows: auto minmax(0, 1fr);
    height: 100%;
    margin-inline: var(--margin);
  }
  .above {
    height: calc(100% - var(--strip));
  }
  .axis,
  .file {
    display: grid;
    grid-template-columns: var(--columns);
    align-items: center;
  }
  .axis {
    margin-right: 44px;
    height: 42px;
    color: var(--quiet);
    font-size: 13px;
  }
  h2 {
    color: var(--fg);
    font-size: 16px;
    font-weight: 600;
  }
  kbd {
    margin-left: 6px;
    color: var(--quiet);
    font: 13px var(--font-source);
  }
  .row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) 44px;
    align-items: center;
    border-top: 1px solid var(--line-subtle);
  }
  .file {
    grid-template-rows: auto auto;
    align-content: center;
    min-height: 81px;
    scroll-margin-block: 2px;
    padding-block: 12px;
  }
  .title {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    padding-right: 12px;
    font-size: 18px;
    font-weight: 500;
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .dot {
    color: var(--focus);
  }
  .file:is(:hover, :focus-visible) .name {
    color: var(--focus);
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .count,
  .axis > span {
    text-align: right;
  }
  .count {
    grid-row: 1 / 3;
    grid-column: 2;
    font: 14px var(--font-number);
  }
  time {
    grid-row: 2;
    color: var(--quiet);
    font-size: 13px;
  }
  .bars {
    grid-row: 1 / 3;
    grid-column: 3;
    margin-left: 32px;
  }
  .remove {
    width: 44px;
    height: 44px;
    color: var(--quiet);
    font-size: 20px;
    text-align: center;
    opacity: 0;
  }
  .row:hover .remove,
  .row:focus-within .remove {
    opacity: 1;
  }
  .remove:hover {
    color: var(--bad);
  }
  @media (hover: none) {
    .remove {
      opacity: 1;
    }
  }
  @media (width < 720px) {
    .recent {
      --columns: minmax(0, 1fr) 64px;
    }
    .title {
      font-size: 16px;
    }
    .bars {
      grid-row: 3;
      grid-column: 1 / -1;
      margin: 10px 0 0;
    }
    .bars:empty {
      display: none;
    }
  }
</style>
