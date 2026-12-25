<script lang="ts">
  import { tick } from "svelte";
  import type { Field, Sheet } from "#features/compile";
  import { DraftLabel } from "#features/edit";
  import { moveInFields } from "./cells.ts";
  import FieldRow from "./field-row.svelte";
  import { shownFields } from "./frame.ts";
  import type { MapState } from "./map.svelte.ts";
  import Properties from "./properties.svelte";
  import { wordsOf } from "./strip.ts";

  interface Props {
    map: MapState;
    sheet: Sheet;
    node: number;
    fields: readonly Field[];
    isBroken: boolean;
  }

  let { map, sheet, node, fields, isBroken }: Props = $props();

  let table = $state<HTMLElement>();
  let source = $state<HTMLElement>();
  let first = $state(0);
  /** The lines of the source above its view. */
  let above = $state(0);

  const shown = $derived(shownFields(fields.length));
  const isLong = $derived(!map.frame.phone && fields.length > shown);
  const { editing } = $derived(map.host);
  const selected = $derived(map.host.selected?.field ?? -1);
  const extraWords = $derived(wordsOf(sheet.width(node), sheet.isMsb0(node)).length - 1);
  const hasSource = $derived(map.host.source === "closed");

  const lines = $derived(shown + extraWords + 2);
  const hasMore = $derived(!map.frame.phone && above + lines < map.declaration.length);

  function turn() {
    source?.scrollBy({ top: (lines - 1) * map.frame.fieldRow });
  }

  /** Two lists of different lengths reach their ends together. */
  function follow(from: HTMLElement | undefined, to: HTMLElement | undefined) {
    if (table) first = Math.round(table.scrollTop / map.frame.fieldRow);
    if (source) above = Math.round(source.scrollTop / map.frame.fieldRow);
    if (!from || !to) return;
    const range = from.scrollHeight - from.clientHeight;
    if (range <= 0) return;
    const top = (from.scrollTop / range) * (to.scrollHeight - to.clientHeight);
    if (Math.abs(to.scrollTop - top) > 1) to.scrollTop = top;
  }

  const panel = $derived(map.properties);

  /** Escape gives the box its value back, and then leaves the form. */
  function leave({ target }: KeyboardEvent) {
    const isBox = target instanceof HTMLInputElement;
    if (editing.cancel() && isBox) void tick().then(() => target.select());
    else void map.focusRegister(node);
  }

  function keydown(event: KeyboardEvent) {
    const isBox = event.target instanceof HTMLInputElement;
    if (event.key === "Escape") {
      event.preventDefault();
      leave(event);
    } else if (event.key === "Enter" && !isBox) return;
    else if (event.key === "Enter" && !editing.commit()) event.preventDefault();
    else {
      const moved = moveInFields(event);
      if (moved) event.preventDefault();
      if (moved === "end") void map.focusRegister(node);
    }
  }
</script>

<div
  class={["form", { broken: isBroken, alone: !hasSource, wide: extraWords > 0 }]}
  role="presentation"
  onkeydown={keydown}
  style:--rows={shown + extraWords}
  style:--field-panel={(panel ?? -1) >= 0 ? map.panelRows : 0}
  style:--height="{map.formHeight}px"
>
  <div role="table" aria-label="Fields">
    {#if panel === -1}<Properties {map} {sheet} {node} field={-1} />{/if}
    <div class="cells labels" role="row" style:--extra={extraWords}>
      <span role="columnheader">Bits</span>
      <span role="columnheader">
        Field
        {#if isLong}
          <b class="range">
            {first + 1}–{first + shown} / {fields.length} {first + shown < fields.length ? "↓" : ""}
          </b>
        {/if}
      </span>
      <span role="columnheader">SW</span>
      <span role="columnheader">HW</span>
      <span role="columnheader">Reset</span>
    </div>
    <div class="entries" role="rowgroup" bind:this={table} onscroll={() => follow(table, source)}>
      {#each fields as field, index (index)}
        <div
          class={["cells entry", { selected: index === selected }]}
          role="row"
          data-row={index}
          aria-current={index === selected || undefined}
          onfocusin={() => index !== selected && map.host.select({ node, field: index }, true)}
        >
          <FieldRow
            {map}
            {field}
            {index}
            members={sheet.members(node, index)}
            isStop={index === Math.max(0, selected)}
            disabled={isBroken}
          />
        </div>
        {#if panel === index}<Properties {map} {sheet} {node} field={index} />{/if}
      {/each}
    </div>
    <div class="actions">
      <button class={{ on: panel !== undefined }} title="P" onclick={() => map.toggleProperties()}>
        Properties
      </button>
    </div>
  </div>
  {#if hasSource}
    <div class="declaration">
      <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
      <pre
        class="source"
        aria-label="Declaration"
        tabindex="0"
        bind:this={source}
        onscroll={() => follow(source, table)}
        >{map.declaration.join("\n")}</pre>
      {#if hasMore}
        <button class="more" aria-label="More source" onclick={turn}>↓</button>
      {/if}
    </div>
  {/if}
  <DraftLabel {editing} />
</div>

<style>
  .form {
    --row: 32px;
    display: grid;
    grid-template-columns: 46% minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
    gap: 2.5%;
    height: var(--height);
    padding: 6px 14px 0;
    border-block: 1px solid var(--line);
    background: var(--pad);
  }
  .form.alone {
    grid-template-columns: minmax(0, 1fr);
    padding-inline: 7px;
  }
  .cells {
    display: grid;
    grid-template-columns: 13% minmax(0, 1fr) 11% 11% 16%;
    align-items: center;
    height: var(--row);
    font-size: 14px;
  }
  .cells > * {
    min-width: 0;
    padding: 0 4px;
  }
  .cells > :last-child {
    padding-right: 7px;
    text-align: right;
  }
  .wide .cells {
    grid-template-columns: 13% minmax(0, 1fr) 10% 10% 28%;
  }
  .labels {
    align-items: end;
    height: calc((1 + var(--extra)) * var(--row));
    color: var(--quiet);
    font-size: 13px;
  }
  .labels > * {
    line-height: var(--row);
  }
  .range {
    margin-left: 12px;
    color: var(--focus);
    font-weight: 400;
  }
  .entries {
    height: calc((var(--rows) + var(--field-panel, 0)) * var(--row));
    overflow: auto;
    scrollbar-width: none;
  }
  .entry > :global(*) {
    padding: 0;
  }
  .entry:hover,
  .entry.selected {
    background: var(--track);
  }
  .actions {
    display: flex;
    gap: 12px;
    align-items: center;
    height: var(--row);
    padding: 0 4px;
    font-size: 14px;
  }
  .actions button {
    height: 100%;
  }
  .actions button:hover {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .actions .on,
  .actions button:focus-visible {
    color: var(--focus);
  }
  .declaration {
    position: relative;
    min-width: 0;
    height: calc(100% - 4px);
  }
  .more {
    position: absolute;
    right: 0;
    bottom: 0;
    width: 32px;
    height: 32px;
    background: var(--pad);
    color: var(--focus);
    text-align: center;
  }
  .source {
    height: 100%;
    margin: 0;
    padding: 0 12px;
    overflow: auto;
    background: var(--bg);
    font: 13px / var(--row) var(--font-source);
    scrollbar-width: none;
    white-space: pre;
  }
  .broken .entries {
    opacity: 0.68;
  }
  @media (width <= 1160px) {
    .form {
      grid-template-columns: 48% minmax(0, 1fr);
      gap: 1%;
    }
    .cells {
      font-size: 13px;
    }
  }
  @media (width <= 1100px) {
    .form {
      grid-template-columns: 42% minmax(0, 1fr);
    }
    .cells {
      grid-template-columns: 14% minmax(0, 1fr) 9% 9% 15%;
    }
    .cells > * {
      padding-inline: 1px;
    }
    .source {
      font-size: 12px;
    }
  }
  @media (width < 960px) {
    .form {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: auto minmax(0, 1fr);
      gap: 4px;
    }
  }
  @media (width < 720px) {
    .form {
      --row: 38px;
      gap: 0;
      padding: 6px 4px 0;
    }
    .cells {
      grid-template-columns: 13% minmax(0, 1fr) 9% 9% 14%;
    }
    .labels {
      height: 30px;
      font-size: 12px;
    }
    .labels > * {
      line-height: 22px;
    }
    .entries {
      height: auto;
    }
    .declaration {
      height: auto;
    }
    .source {
      height: auto;
      margin: 10px 0 8px;
      padding: 4px;
      font-size: 12px;
      line-height: 20px;
    }
  }
</style>
