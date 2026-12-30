<script lang="ts">
  import type { Field, Sheet } from "#features/compile";
  import { DraftLabel } from "#features/edit";
  import { isListOpen, moveInFields } from "./cells.ts";
  import FormActions from "./form-actions.svelte";
  import FieldRow from "./field-row.svelte";
  import type { MapState } from "./map.svelte.ts";
  import Properties from "./properties.svelte";

  interface Props {
    map: MapState;
    sheet: Sheet;
    node: number;
    fields: readonly Field[];
    isBroken: boolean;
  }

  let { map, sheet, node, fields, isBroken }: Props = $props();

  const { editing, selected, source } = $derived(map.host);
  const active = $derived(selected?.field ?? -1);
  const swLength = $derived(fields.reduce((n, field) => Math.max(n, field.software.length), 0));

  function keydown(event: KeyboardEvent) {
    if (
      event.defaultPrevented ||
      event.isComposing ||
      event.keyCode === 229 ||
      event.getModifierState("AltGraph")
    )
      return;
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
      if (typeof moved === "object") {
        if (editing.commit()) void map.focusBox(moved);
      } else if (moved === "end") {
        if (!event.shiftKey) map.closeProperties();
        void map.returnToRegister();
      }
    }
  }
</script>

<div
  class={["form", { broken: isBroken, split: source !== "closed" }]}
  role="presentation"
  data-register-editor
  onkeydown={keydown}
>
  <div class="tools">
    <FormActions {map} {sheet} {node} {isBroken} />
  </div>
  {#if map.properties !== undefined}
    <div class="pane"><Properties {map} {sheet} {node} field={map.properties} /></div>
  {:else if map.showsDeclaration}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <pre class="pane source" id="declaration" aria-label="Declaration" tabindex="0">{
      map.declaration.join("\n")
    }</pre>
  {/if}
  <div class="table-col">
    <div
      role="table"
      aria-label="Fields"
      style:--sw="{swLength}ch"
      style:--field-size="{map.frame.fieldSize}px"
    >
      <div class="cells labels" role="row">
        <span role="columnheader">Bits</span>
        <span role="columnheader" {@attach map.observeFieldColumn}>Field</span>
        <span role="columnheader">SW</span>
        <span role="columnheader">HW</span>
        <span role="columnheader">{editing.word === undefined ? "Reset" : "Value"}</span>
      </div>
      <div class="entries" role="rowgroup">
        {#each fields as field, index (index)}
          <div
            class="cells entry"
            role="row"
            data-row={index}
            data-field-row={index}
            aria-current={index === active || undefined}
            onfocusin={() => map.selectField(node, index)}
          >
            <FieldRow
              {map}
              {field}
              {index}
              {sheet}
              {node}
              isStop={index === Math.max(0, active)}
              disabled={isBroken}
            />
          </div>
        {/each}
      </div>
    </div>
  </div>
  <DraftLabel {editing} measure={map.measureOthers} />
</div>

<style>
  .form {
    display: flex;
    flex-flow: row-reverse wrap;
    align-items: start;
    gap: 8px 32px;
  }
  .tools {
    container: fields / inline-size;
    flex-basis: 100%;
  }
  .table-col {
    container: fields / inline-size;
    flex: 3 1 548px;
    min-width: 0;
  }
  .pane {
    flex: 2 1 360px;
    min-width: 0;
  }
  .split .pane {
    flex-basis: 100%;
  }
  .cells {
    display: grid;
    grid-template-columns: 114px minmax(0, 1fr) 14% 14% 22%;
    align-items: center;
    padding-inline: 10px;
    font: var(--field-size) var(--font-source);
  }
  .labels {
    min-height: 36px;
    border-bottom: 1px solid var(--line);
    color: var(--quiet);
  }
  .labels span {
    padding-left: 4px;
    font: 14px var(--font-label);
  }
  .labels span:first-child {
    padding-left: 20px;
  }
  .entry {
    align-items: start;
    padding-block: 4.5px;
    border-bottom: 1px solid var(--line-subtle);
  }
  .entry:hover {
    background: var(--hover);
  }
  .entry[aria-current] {
    background: var(--row-active);
  }
  .entry[aria-current] :global(.field .name) {
    color: var(--focus);
  }
  .entry :global(:is(input, select):focus) {
    background: var(--input-bg);
  }
  @media (hover: hover) and (not (any-pointer: coarse)) {
    .entry:not(:hover, :focus-within, [aria-current])
      :global(.secondary-action:not([aria-expanded="true"])) {
      opacity: 0;
      pointer-events: none;
    }
  }
  .source {
    margin: 0;
    padding: 12px 16px;
    border: 1px solid var(--line);
    background: var(--well);
    font: 13px / 1.7 var(--font-source);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
  .broken .entries {
    opacity: 0.68;
  }
  @container fields (width < 780px) {
    .cells {
      grid-template-columns: 98px minmax(0, 1fr) max(72px, 13%) 11% 26%;
      padding-inline: 4px;
    }
    .labels span:first-child {
      padding-left: 12px;
    }
  }
  @container fields (width < 520px) {
    .cells {
      grid-template-columns: calc(5ch + 38px) minmax(0, 1fr) max(12%, var(--sw) + 8px) 12% max(
          68px,
          22%
        );
      padding-inline: 0;
    }
    .labels span {
      font-size: 12px;
    }
    .labels span:first-child {
      padding-left: 8px;
    }
  }
</style>
