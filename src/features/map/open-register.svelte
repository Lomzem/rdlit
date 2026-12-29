<script lang="ts">
  import type { Field, Sheet } from "#features/compile";
  import { DraftLabel } from "#features/edit";
  import { isListOpen, moveInFields } from "./cells.ts";
  import FormActions from "./form-actions.svelte";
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
  let sourceTop = $state(0);

  const panel = $derived(map.properties);
  const shown = $derived(
    shownFields(fields.length, map.showsDeclaration && !map.frame.stacked && panel === undefined),
  );
  const isLong = $derived(!map.frame.phone && fields.length > shown);
  const { editing, arranging, canEdit } = $derived(map.host);
  const selected = $derived(map.host.selected?.field ?? -1);
  const extraWords = $derived(wordsOf(sheet.width(node), sheet.isMsb0(node)).length - 1);

  /** Inner content height of the declaration `<pre>` (excluding its 2px border and 12px padding). */
  const declHeight = $derived.by(() => {
    if (map.frame.phone) return 0;
    if (!map.frame.stacked) return Math.max(0, map.formHeight - 30);
    return Math.max(
      0,
      (shownFields(fields.length, true) + extraWords + 2) * map.frame.fieldRow - 14,
    );
  });
  const maxSourceScroll = $derived(
    Math.max(0, map.declaration.length * map.frame.sourceRow - declHeight),
  );
  const hasMore = $derived(!map.frame.phone && sourceTop < maxSourceScroll - 2);

  function turn() {
    const page = Math.max(1, Math.floor(declHeight / map.frame.sourceRow) - 1);
    source?.scrollBy({ top: page * map.frame.sourceRow });
  }

  /** Two lists of different lengths reach their ends together. */
  function follow(from: HTMLElement | undefined, to: HTMLElement | undefined) {
    if (table) first = Math.round(table.scrollTop / map.frame.fieldRow);
    if (source) sourceTop = source.scrollTop;
    if (!from || !to) return;
    const range = from.scrollHeight - from.clientHeight;
    if (range <= 0) return;
    const top = (from.scrollTop / range) * (to.scrollHeight - to.clientHeight);
    if (Math.abs(to.scrollTop - top) > 1) to.scrollTop = top;
  }

  function keydown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing) return;
    const isBox = event.target instanceof HTMLInputElement;
    if (isListOpen(event)) event.stopPropagation();
    else if (event.key === "Escape") {
      event.preventDefault();
      void map.escapeRegister(event.target);
    } else if (event.key === "Enter" && !isBox) return;
    else if (event.key === "Enter" && !editing.commit()) event.preventDefault();
    else {
      const moved = moveInFields(event);
      if (moved) event.preventDefault();
      if (moved === "end") void map.returnToRegister();
    }
  }
</script>

<div
  class={["form", { broken: isBroken, alone: !map.showsDeclaration, wide: extraWords > 0 }]}
  role="presentation"
  onkeydown={keydown}
  style:--rows={shown}
  style:--height="{map.formHeight}px"
>
  <div class="table-col">
    <div role="table" aria-label="Fields">
      <div class="cells labels" role="row" style:--extra={extraWords}>
        <span role="columnheader">Bits</span>
        <span role="columnheader">
          Field
          {#if isLong}
            <b class="range">
              {first + 1}–{first + shown} / {fields.length}
              {first + shown < fields.length ? "↓" : ""}
            </b>
          {/if}
        </span>
        <span role="columnheader">SW</span>
        <span role="columnheader">HW</span>
        <span role="columnheader">{editing.word === undefined ? "Reset" : "Value"}</span>
      </div>
      <div class="entries" role="rowgroup" bind:this={table} onscroll={() => follow(table, source)}>
        {#each fields as field, index (index)}
          <div
            class={["cells entry", { selected: index === selected }]}
            role="row"
            data-row={index}
            data-field-row={index}
            aria-current={index === selected || undefined}
            onfocusin={() => map.selectField(node, index)}
          >
            <FieldRow
              {map}
              {field}
              {index}
              {sheet}
              {node}
              isStop={index === Math.max(0, selected)}
              disabled={isBroken}
            />
          </div>
        {/each}
      </div>
    </div>
    {#if canEdit || map.host.source === "closed"}
      <div class="field-actions">
        {#if canEdit}
          <button
            class="add"
            aria-disabled={arranging.isFull}
            title="F"
            data-key="fields"
            disabled={isBroken}
            onfocus={() => (map.showsCapacity = arranging.isFull)}
            onblur={() => (map.showsCapacity = false)}
            onclick={() => {
              map.showsCapacity = arranging.isFull;
              if (!arranging.isFull) arranging.addField();
            }}
          >
            + Field
          </button>
        {/if}
        {#if map.host.source === "closed"}
          <button
            class="disclosure"
            aria-expanded={map.showsDeclaration}
            aria-controls={map.showsDeclaration ? "declaration" : undefined}
            onclick={({ currentTarget }) => map.toggleDeclaration(currentTarget)}
          >
            <span aria-hidden="true">{map.showsDeclaration ? "⌄" : "›"}</span> Declaration
          </button>
        {/if}
      </div>
    {/if}
    {#if panel !== undefined}<Properties {map} {sheet} {node} field={panel} />{/if}
    <FormActions {map} {sheet} {node} {isBroken} />
  </div>
  {#if map.showsDeclaration}
    <div class="declaration">
      <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
      <pre
        class="source"
        id="declaration"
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
  <DraftLabel {editing} measure={map.measureOthers} />
</div>

<style>
  .form {
    --row: 32px;
    display: grid;
    grid-template-columns: 46% minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
    gap: 2.5%;
    height: var(--height);
    padding: 7px 14px 8px;
    border: 1px solid var(--line-strong);
    border-top: 0;
    border-left: 2px solid var(--line-strong);
    background: var(--pad);
  }
  .form.alone {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr);
    gap: 0;
  }
  .table-col {
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .cells {
    /* The longest access code, `rw11crs`, with a gap behind it. */
    --code: 48px;
    display: grid;
    grid-template-columns: 13% minmax(0, 1fr) max(var(--code), 11%) 10% 33%;
    align-items: center;
    height: var(--row);
    font-size: 14px;
  }
  .cells > * {
    min-width: 0;
    padding: 0 4px;
  }
  .cells > :first-child {
    padding-left: 8px;
  }
  .cells > :last-child {
    padding-right: 7px;
    text-align: right;
  }
  .wide .cells {
    grid-template-columns: 13% minmax(0, 1fr) max(var(--code), 10%) 10% 39%;
  }
  .labels {
    align-items: end;
    height: calc((1 + var(--extra)) * var(--row));
    border-bottom: 1px solid var(--line);
    color: var(--quiet);
    font-size: 13px;
    font-weight: 500;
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
    height: calc(var(--rows) * var(--row));
    overflow: auto;
    scrollbar-width: none;
  }
  .entry {
    border-bottom: 1px solid var(--line-subtle);
  }
  .entry:last-child {
    border-bottom-color: transparent;
  }
  .entry > :global(*) {
    padding: 0;
  }
  .entry:hover {
    background: var(--hover);
  }
  .entry.selected {
    background: var(--row-active);
    box-shadow: inset 2px 0 0 var(--focus);
  }
  .entry.selected :global(.field .name) {
    color: var(--focus);
    font-weight: 600;
  }
  .field-actions {
    display: flex;
    gap: 14px;
    align-items: center;
    height: calc(var(--row) + 6px);
    border-top: 1px solid var(--line-subtle);
    color: var(--focus);
    font-size: 14px;
  }
  .field-actions button {
    height: 100%;
    padding-inline: 8px;
  }
  .field-actions button:hover {
    background: var(--hover);
  }
  .add {
    font-weight: 600;
  }
  .add[aria-disabled="true"] {
    color: var(--quiet);
  }
  .disclosure {
    margin-left: auto;
  }
  .disclosure span {
    display: inline-block;
    width: 14px;
    text-align: center;
  }
  .declaration {
    position: relative;
    min-width: 0;
    height: 100%;
  }
  .more {
    position: absolute;
    right: 1px;
    bottom: 1px;
    width: 30px;
    height: 30px;
    border-top: 1px solid var(--line);
    border-left: 1px solid var(--line);
    background: var(--foot);
    color: var(--focus);
    text-align: center;
  }
  .source {
    height: 100%;
    margin: 0;
    padding: 6px 12px;
    overflow: auto;
    border: 1px solid var(--line);
    background: var(--well);
    font: 13px / 24px var(--font-source);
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
      grid-template-columns: 14% minmax(0, 1fr) max(var(--code), 9%) 9% 34%;
    }
    .cells > * {
      padding-inline: 1px;
    }
    .cells > :first-child {
      padding-left: 6px;
    }
    .source {
      padding: 6px 8px;
      font-size: 12px;
    }
  }
  @media (width < 960px) {
    .form {
      grid-template-columns: minmax(0, 1fr);
      grid-template-rows: auto minmax(0, 1fr);
      gap: 8px;
    }
  }
  @media (width < 720px) {
    .form {
      --row: 38px;
      gap: 0;
      padding: 7px 4px 8px;
    }
    .cells {
      grid-template-columns: 13% minmax(0, 1fr) max(var(--code), 9%) 9% 34%;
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
      margin-top: 6px;
    }
    .source {
      height: auto;
      margin: 0;
      padding: 6px 8px;
      font-size: 12px;
      line-height: 20px;
    }
  }
</style>
