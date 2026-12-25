<script lang="ts">
  import { ToolbarButton, Toolbar } from "@ui-sdk/svelte/toolbar";
  import type { Sheet } from "#features/compile";
  import { hexOf, ValueBox } from "#features/edit";
  import CommandMenu, { type Command } from "#lib/ui/command-menu.svelte";
  import type { MapState } from "./map.svelte.ts";

  interface Props {
    map: MapState;
    sheet: Sheet;
    node: number;
    isBroken: boolean;
  }

  let { map, sheet, node, isBroken }: Props = $props();

  const { arranging, canEdit, editing, source } = $derived(map.host);
  const width = $derived(sheet.width(node));
  const isDecoding = $derived(editing.word !== undefined);
  const commands: readonly Command[] = [
    {
      value: "folder",
      label: "Move to folder…",
      key: "M",
      onselect: () => arranging.askFolder(),
    },
    {
      value: "address",
      label: "Move to address…",
      key: "@",
      onselect: () => arranging.askAddress(),
    },
    { value: "path", label: "Edit folder", onselect: () => map.editFolder() },
    { value: "delete", label: "Delete", key: "Del", onselect: () => arranging.askDelete() },
  ];

  async function select() {
    await map.close();
    arranging.pick(node);
  }

  /** The value stands below the values of the fields. */
  function goUp(event: KeyboardEvent) {
    if (event.key !== "ArrowUp" || !(event.target instanceof HTMLInputElement)) return;
    event.preventDefault();
    void map.focusBox({ field: 0, key: "value" });
  }
</script>

<div role="presentation" class={["actions", { decoding: isDecoding }]} onkeydown={goUp}>
  <Toolbar aria-label="Actions">
    {#if canEdit}
      <ToolbarButton
        class={arranging.isFull || isDecoding ? "quiet" : "add"}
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
      </ToolbarButton>
    {/if}
    <ToolbarButton
      class={map.properties === undefined ? undefined : "on"}
      title="P"
      disabled={isBroken}
      onclick={() => map.toggleProperties()}
    >
      Properties
    </ToolbarButton>
    {#if canEdit && source === "closed"}
      <span class="commands">
        <ToolbarButton title="Space" disabled={isBroken} onclick={select}>Select</ToolbarButton>
        <CommandMenu {commands} after="none">
          {#snippet trigger({ props })}
            <ToolbarButton {...props} disabled={isBroken}>Move / Delete</ToolbarButton>
          {/snippet}
        </CommandMenu>
      </span>
    {/if}
    {#if editing.word !== undefined}
      <span class="word">
        <ValueBox
          {editing}
          box={{ field: -1, key: "word" }}
          value={hexOf(editing.word, width / 4)}
          label="Hex value"
          hasNote
        />
      </span>
    {/if}
    <ToolbarButton
      class="decode"
      data-decode
      title="D"
      disabled={isBroken}
      onclick={() => map.toggleDecode()}
    >
      {isDecoding ? "Done" : "Decode"}
    </ToolbarButton>
  </Toolbar>
</div>

<style>
  .actions {
    height: var(--row);
    padding: 0 4px;
  }
  .actions > :global([role="toolbar"]) {
    display: flex;
    gap: 12px;
    align-items: center;
    height: 100%;
    font-size: 14px;
  }
  .actions :global(button) {
    flex: none;
    height: 100%;
    white-space: nowrap;
  }
  .actions :global(button:hover:not(:disabled)) {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .commands {
    display: flex;
    gap: 14px;
    height: 100%;
  }
  .word {
    --box: 0 7px 0 0;
    flex: 1;
    height: 20px;
    min-width: 0;
    font-size: 15px;
    text-align: right;
  }
  .actions :global(button.add) {
    color: var(--focus);
  }
  .decoding :global(button),
  .actions :global(button.quiet) {
    color: var(--quiet);
  }
  .actions :global(button.on),
  .actions :global(button:focus-visible) {
    color: var(--focus);
  }
  .actions :global(button.decode) {
    width: 58px;
    margin-left: auto;
    color: var(--focus);
    text-align: right;
  }
  .word ~ :global(button.decode) {
    margin-left: 0;
  }
  @media (width <= 1100px) {
    .actions > :global([role="toolbar"]) {
      gap: 6px;
      font-size: 12px;
    }
    .commands {
      gap: 6px;
    }
    .word {
      height: 16px;
      font-size: 12px;
    }
  }
  @media (720px <= width < 960px) {
    .actions > :global([role="toolbar"]) {
      gap: 14px;
      font-size: 14px;
    }
    .word {
      height: 20px;
      font-size: 14px;
    }
  }
  @media (width < 720px) {
    .actions {
      height: 44px;
      padding: 0;
    }
    .actions > :global([role="toolbar"]) {
      gap: 5px;
    }
    .commands {
      gap: 7px;
    }
    .decoding .commands {
      display: none;
    }
    .word {
      --box: 0;
      height: 32px;
      font-size: 11px;
    }
    .actions :global(button.decode) {
      width: 43px;
    }
  }
</style>
