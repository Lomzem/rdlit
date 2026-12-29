<script lang="ts">
  import { ToolbarButton, Toolbar } from "@ui-sdk/svelte/toolbar";
  import type { Sheet } from "#features/compile";
  import { ValueBox } from "#features/edit";
  import { hexOf } from "#lib/hex.ts";
  import CommandMenu, { type Command } from "#lib/ui/command-menu.svelte";
  import type { MapState } from "./map.svelte.ts";

  interface Props {
    map: MapState;
    sheet: Sheet;
    node: number;
    isBroken: boolean;
  }

  let { map, sheet, node, isBroken }: Props = $props();

  const { arranging, editing } = $derived(map.host);
  const width = $derived(sheet.width(node));
  const isDecoding = $derived(editing.word !== undefined);
  const commands: readonly Command[] = [
    { value: "group", label: "Group…", key: "M", onselect: () => arranging.askFolder() },
    { value: "path", label: "Edit group", onselect: () => map.editFolder() },
    {
      value: "address",
      label: "Move to address…",
      key: "@",
      onselect: () => arranging.askAddress(),
    },
    {
      value: "delete",
      label: "Delete",
      key: "Del",
      startsGroup: true,
      onselect: () => arranging.askDelete(),
    },
  ];

  function addField() {
    map.showsCapacity = arranging.isFull;
    if (!arranging.isFull) arranging.addField();
  }

  /** The value stands below the values of the fields. */
  function goUp(event: KeyboardEvent) {
    if (event.isComposing || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey)
      return;
    if (event.key !== "ArrowUp" || !(event.target instanceof HTMLInputElement)) return;
    event.preventDefault();
    void map.focusBox({ field: 0, key: "value" });
  }
</script>

<div role="presentation" class={["actions", { decoding: isDecoding }]} onkeydown={goUp}>
  <Toolbar aria-label="Actions">
    {#if map.host.canEdit}
      <ToolbarButton
        class="add"
        aria-label="+ Field"
        aria-disabled={arranging.isFull}
        title="F"
        data-key="fields"
        disabled={isBroken}
        onfocus={() => (map.showsCapacity = arranging.isFull)}
        onblur={() => (map.showsCapacity = false)}
        onclick={addField}
      >
        +<span class="field">Field</span>
      </ToolbarButton>
    {/if}
    <ToolbarButton
      aria-label="Properties"
      aria-pressed={map.properties !== undefined}
      title="P"
      disabled={isBroken}
      onclick={() => map.toggleProperties()}
    >
      <svg class="sliders" aria-hidden="true" viewBox="0 0 24 24">
        <path d="M2 7h4m5 0h11M2 17h11m5 0h4" />
        <circle cx="8.5" cy="7" r="2.5" />
        <circle cx="15.5" cy="17" r="2.5" />
      </svg>
      <span class="properties">Properties</span>
    </ToolbarButton>
    {#if editing.word !== undefined}
      <span class="word">
        <ValueBox
          {editing}
          box={{ field: -1, key: "word" }}
          value={hexOf(editing.word, width / 4)}
          label="Hex value"
        />
      </span>
    {/if}
    <ToolbarButton
      class={isDecoding ? "done" : undefined}
      data-decode
      title="D"
      disabled={isBroken}
      onclick={() => map.toggleDecode()}
    >
      {isDecoding ? "Done" : "Decode"}
    </ToolbarButton>
    {#if map.host.source === "closed"}
      <ToolbarButton
        class="declaration"
        title="Declaration"
        aria-expanded={map.showsDeclaration}
        aria-controls={map.showsDeclaration ? "declaration" : undefined}
        onclick={({ currentTarget }) => map.toggleDeclaration(currentTarget)}
      >
        <svg class="code" aria-hidden="true" viewBox="0 0 24 24">
          <path d="m7 6-6 6 6 6m10-12 6 6-6 6M14 3l-4 18" />
        </svg>
        <span class="label">Declaration</span>
      </ToolbarButton>
    {/if}
    {#if map.canArrange}
      <CommandMenu {commands} after="none">
        {#snippet trigger({ props })}
          <ToolbarButton {...props} class="more" disabled={isBroken} aria-label="More" title="More">
            •••
          </ToolbarButton>
        {/snippet}
      </CommandMenu>
    {/if}
  </Toolbar>
</div>

<style>
  .actions {
    container-type: inline-size;
    height: calc(var(--row) + 6px);
    border-top: 1px solid var(--line);
    background: var(--foot);
  }
  .actions > :global([role="toolbar"]) {
    display: flex;
    align-items: center;
    gap: 4px;
    height: 100%;
    font-size: 13.5px;
  }
  .actions :global(button) {
    flex: none;
    height: calc(100% - 6px);
    padding-inline: 10px;
    border-radius: 4px;
    white-space: nowrap;
    text-align: center;
  }
  .actions :global(.add) {
    font-weight: 600;
    color: var(--focus);
  }
  .actions :global(.add[aria-disabled="true"]) {
    color: var(--quiet);
  }
  .actions :global(button:hover:not(:disabled)) {
    background: var(--hover);
  }
  .actions :global(button[aria-pressed="true"]),
  .actions :global(.declaration[aria-expanded="true"]) {
    box-shadow: inset 0 -2px var(--focus);
    background: var(--row-active);
    color: var(--focus);
  }
  .actions :global(button:focus-visible) {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }
  .actions :global(.more) {
    min-width: 36px;
    margin-left: auto;
    letter-spacing: 1px;
  }
  .actions :global(button.done),
  .actions :global(button.done:hover:not(:disabled)) {
    background: var(--focus);
    color: var(--focus-ink);
    font-weight: 600;
  }
  .actions :global(button.done:focus-visible) {
    outline-color: var(--focus-ink);
    outline-offset: -4px;
  }
  .word {
    --box: 0 6px;
    flex: 1;
    min-width: 0;
    max-width: 25ch;
    height: calc(100% - 8px);
    background: var(--input-bg);
    text-align: right;
  }
  .field {
    margin-left: 3px;
  }
  svg {
    display: none;
    width: 17px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
  }
  @container (width < 500px) {
    .actions > :global([role="toolbar"]) {
      gap: 0;
      font-size: 12.5px;
    }
    .actions :global(button) {
      padding-inline: 6px;
    }
    .decoding .label {
      display: none;
    }
    .decoding .code {
      display: block;
    }
  }
  @container (width < 330px) {
    .actions :global(button) {
      min-width: 30px;
      padding-inline: 4px;
    }
    .decoding .properties,
    .decoding .field,
    .label {
      display: none;
    }
    .decoding .sliders,
    .actions .code {
      display: block;
      margin: auto;
    }
    .word {
      --box: 0 2px;
      font-size: 11px;
    }
  }
</style>
