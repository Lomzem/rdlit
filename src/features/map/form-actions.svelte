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

<div role="presentation" class="actions" onkeydown={goUp}>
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
      data-map-shortcut="properties"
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
        data-keeps-draft
        aria-label="Declaration"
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
  .actions > :global([role="toolbar"]) {
    display: flex;
    align-items: center;
    flex-wrap: wrap;
    gap: 4px;
    padding-top: 10px;
    font-size: 15px;
  }
  .actions :global(button) {
    flex: none;
    height: 44px;
    padding-inline: 12px;
    white-space: nowrap;
    text-align: center;
  }
  .actions :global(.add) {
    font-weight: 600;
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
    color: var(--focus);
  }
  .actions :global(.more) {
    min-width: 44px;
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
    --box: 0 8px;
    flex: 1 0 21ch;
    max-width: 25ch;
    height: 44px;
    background: var(--input-bg);
    box-shadow: inset 0 0 0 1px var(--line);
    font: 14px var(--font-source);
    text-align: right;
  }
  .field {
    margin-left: 4px;
  }
  svg {
    display: none;
    width: 18px;
    margin: auto;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.7;
  }
  @container fields (width < 640px) {
    .actions > :global([role="toolbar"]) {
      gap: 0;
      font-size: 14px;
    }
    .actions :global(button) {
      padding-inline: 8px;
      min-width: 44px;
    }
    .word {
      order: -1;
      flex-basis: 100%;
      max-width: none;
      margin-bottom: 6px;
    }
  }
  @container fields (width < 390px) {
    .label {
      display: none;
    }
    .code {
      display: block;
    }
  }
  @container fields (width < 310px) {
    .properties {
      display: none;
    }
    .sliders {
      display: block;
    }
  }
</style>
