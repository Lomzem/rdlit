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

  const { arranging, canEdit, editing } = $derived(map.host);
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
      aria-pressed={map.properties !== undefined}
      title="P"
      disabled={isBroken}
      onclick={() => map.toggleProperties()}
    >
      Properties
    </ToolbarButton>
    {#if map.canArrange}
      <span class="commands">
        <ToolbarButton title="Space" disabled={isBroken} onclick={select}>Select</ToolbarButton>
        <CommandMenu {commands} after="none">
          {#snippet trigger({ props })}
            <ToolbarButton {...props} disabled={isBroken} aria-label="Move / Delete">
              <span class="full">Move / Delete</span><span class="compact">•••</span>
            </ToolbarButton>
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
        />
      </span>
    {/if}
    <ToolbarButton
      class={isDecoding ? "decode done" : "decode"}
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
    container-type: inline-size;
    height: calc(var(--row) + 6px);
    padding: 0 8px;
    border-top: 1px solid var(--line);
    background: var(--foot);
  }
  .actions > :global([role="toolbar"]) {
    display: flex;
    gap: 10px;
    align-items: center;
    height: 100%;
    font-size: 13.5px;
  }
  .actions :global(button) {
    flex: none;
    height: 100%;
    white-space: nowrap;
  }
  .actions :global(button:hover:not(:disabled, .on, .decode)) {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .compact {
    display: none;
    min-width: 28px;
    text-align: center;
  }
  .commands {
    display: flex;
    gap: 12px;
    align-items: center;
    height: 100%;
  }
  .word {
    --box: 0 7px 0 0;
    flex: 1;
    height: 22px;
    min-width: 0;
    font-size: 14px;
    text-align: right;
  }
  .actions :global(button.add) {
    color: var(--focus);
    font-weight: 500;
  }
  .decoding :global(button:not(.decode, .on)),
  .actions :global(button.quiet) {
    color: var(--quiet);
  }
  .actions :global(button.on) {
    height: 24px;
    padding: 0 8px;
    border: 1px solid var(--focus);
    background: var(--row-active);
    color: var(--focus);
    font-weight: 500;
  }
  .decoding :global(button.on) {
    padding: 0 5px;
  }
  .actions :global(button:focus-visible) {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }
  .actions :global(button.decode) {
    height: 24px;
    margin-left: auto;
    padding: 0 9px;
    border: 1px solid var(--line-strong);
    background: var(--input-bg);
    color: var(--fg);
    font-size: 13px;
    text-align: center;
  }
  .actions :global(button.decode:hover:not(:disabled)) {
    border-color: var(--focus);
    color: var(--focus);
  }
  .actions :global(button.decode.done) {
    border-color: var(--focus);
    background: var(--focus);
    color: var(--focus-ink);
    font-weight: 600;
  }
  .actions :global(button.decode.done:focus-visible) {
    outline-color: var(--focus-ink);
    outline-offset: -4px;
  }
  .actions :global(button.decode.done:hover:not(:disabled)) {
    color: var(--focus-ink);
  }
  .word ~ :global(button.decode) {
    margin-left: 0;
  }
  @media (width <= 1100px) {
    .actions {
      padding: 0 6px;
    }
    .actions > :global([role="toolbar"]) {
      gap: 6px;
      font-size: 12px;
    }
    .commands {
      gap: 6px;
    }
    .actions :global(button.on) {
      padding: 0 6px;
    }
    .actions :global(button.decode) {
      padding: 0 7px;
      font-size: 12px;
    }
    .word {
      height: 18px;
      font-size: 12px;
    }
  }
  @media (720px <= width < 960px) {
    .actions > :global([role="toolbar"]) {
      gap: 12px;
      font-size: 13.5px;
    }
    .word {
      height: 22px;
      font-size: 14px;
    }
  }
  @media (width < 720px) {
    .actions {
      height: 44px;
      padding: 0 4px;
    }
    .actions > :global([role="toolbar"]) {
      gap: 6px;
      font-size: 12.5px;
    }
    .commands {
      gap: 7px;
    }
    .decoding .commands {
      display: none;
    }
    .word {
      --box: 0 4px;
      height: 30px;
      font-size: 11px;
    }
    .actions :global(button.on) {
      height: 32px;
      padding: 0 6px;
    }
    .actions :global(button.decode) {
      height: 32px;
      padding: 0 8px;
      font-size: 12px;
    }
  }
  @container (width < 420px) {
    .decoding .full {
      display: none;
    }
    .decoding .compact {
      display: block;
    }
  }
  @media (width < 384px) {
    .full {
      display: none;
    }
    .compact {
      display: block;
    }
    .actions > :global([role="toolbar"]) {
      font-size: 12px;
    }
    .actions :global(button.on),
    .actions :global(button.decode) {
      padding: 0 4px;
    }
  }
</style>
