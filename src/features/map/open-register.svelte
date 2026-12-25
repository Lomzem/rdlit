<script lang="ts">
  import type { Field, Sheet } from "#features/compile";
  import { shownFields } from "./frame.ts";
  import type { MapState } from "./map.svelte.ts";
  import { resetOf } from "./numbers.ts";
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

  function enumName(index: number) {
    const reset = fields[index]?.reset;
    const members = sheet.members(node, index);
    return members.length === 0 ? "" : (members.find(({ value }) => value === reset)?.name ?? "—");
  }

  function focusField(index: number) {
    const cell = document.getElementById(`field-${index}`);
    cell?.focus({ preventScroll: true });
    cell?.scrollIntoView({ block: "nearest" });
  }

  function keydown(event: KeyboardEvent, index: number) {
    const steps: Readonly<Record<string, number>> = {
      ArrowDown: index + 1,
      ArrowUp: index - 1,
      Home: 0,
      End: fields.length - 1,
      Enter: index + 1,
    };
    const next = steps[event.key];
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    if (next >= 0 && next < fields.length) focusField(next);
    else if (event.key === "Enter") void map.focusRegister(node);
  }
</script>

<div
  class={["form", { broken: isBroken, alone: !hasSource, wide: extraWords > 0 }]}
  style:--rows={shown + extraWords}
  style:--height="{map.formHeight}px"
>
  <div role="table" aria-label="Fields">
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
        {const member = $derived(enumName(index))}
        <div
          class={["cells entry", { selected: index === selected }]}
          role="row"
          id="field-{index}"
          aria-current={index === selected || undefined}
          tabindex={index === Math.max(0, selected) ? 0 : -1}
          onfocus={() => index !== selected && map.host.select({ node, field: index }, true)}
          onkeydown={(event) => keydown(event, index)}
        >
          <span role="cell">{field.bits}</span>
          <span class="field" role="cell">
            <span class="name" title={field.name}>{field.name}</span>
            {#if member}<span class="member">{member}</span>{/if}
          </span>
          <span role="cell">{field.software}</span>
          <span role="cell">{field.hardware}</span>
          <span class="reset" role="cell" title={field.resetSource || undefined}>
            {resetOf(field)}
          </span>
        </div>
      {/each}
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
    height: calc(var(--rows) * var(--row));
    overflow: auto;
    scrollbar-width: none;
  }
  .entry:hover,
  .entry:focus,
  .entry.selected {
    background: var(--track);
  }
  .field {
    display: flex;
    gap: 12px;
    justify-content: space-between;
    white-space: nowrap;
  }
  .name,
  .reset {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .member {
    flex: none;
    max-width: 48%;
    margin-right: 6px;
    overflow: hidden;
    color: var(--quiet);
    font-size: 13px;
    text-overflow: ellipsis;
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
    .entry > :not(:first-child, :last-child) {
      font-size: 12px;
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
