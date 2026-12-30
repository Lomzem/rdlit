<script lang="ts">
  import { matchesFor, type Command } from "#lib/ui/commands.ts";
  import { nameOf, type Shortcut } from "./keys.ts";

  interface Props {
    commands: readonly Command[];
    toggle: Shortcut;
    onclose: () => void;
    onselect: (value: string) => void;
  }

  let { commands, toggle, onclose, onselect }: Props = $props();
  let dialog: HTMLDialogElement;
  let query = $state("");
  let selected = $state<string>();
  const results = $derived(matchesFor(commands, query));
  const active = $derived(
    selected === undefined ? results[0] : results.find((item) => item.value === selected),
  );

  // Closing a modal can return focus to a text box without restoring its selection.
  let restoreSelection: (() => void) | undefined;

  function show(node: HTMLDialogElement) {
    const origin = document.activeElement;
    if (origin instanceof HTMLInputElement || origin instanceof HTMLTextAreaElement) {
      const { selectionStart, selectionEnd, selectionDirection } = origin;
      if (selectionStart !== null && selectionEnd !== null) {
        restoreSelection = () =>
          origin.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? "none");
      }
    }
    node.showModal();
  }

  function reveal(node: HTMLElement) {
    node.scrollIntoView({ block: "nearest" });
  }

  function close() {
    dialog.close();
    restoreSelection?.();
    onclose();
  }

  function choose(command: Command) {
    close();
    onselect(command.value);
  }

  function keydown(event: KeyboardEvent) {
    const name = nameOf(event);
    if (name === undefined) return;
    if (name === "ArrowDown" || name === "ArrowUp") {
      const count = results.length;
      const index = active ? results.indexOf(active) : -1;
      const step = name === "ArrowDown" ? 1 : -1;
      if (count) selected = results[(index + step + count) % count]?.value;
    } else if (name === "Enter") {
      if (active && !event.repeat) choose(active);
    } else if (name === "Escape" || Object.hasOwn(toggle.keys, name)) {
      if (!event.repeat) close();
    } else return;
    event.preventDefault();
  }
</script>

<dialog
  aria-label="Commands"
  closedby="any"
  data-keeps-draft
  bind:this={dialog}
  {@attach show}
  oncancel={close}
>
  <input
    role="combobox"
    aria-label="Commands"
    aria-controls="command-results"
    aria-expanded="true"
    aria-autocomplete="list"
    aria-activedescendant={active && `command-${active.value}`}
    placeholder="Commands"
    autocomplete="off"
    spellcheck="false"
    bind:value={query}
    oninput={() => (selected = undefined)}
    onkeydown={keydown}
  />
  <div id="command-results" role="listbox" aria-label="Commands">
    {#each results as command (command.value)}
      <button
        role="option"
        id="command-{command.value}"
        aria-selected={command === active}
        tabindex="-1"
        onmousedown={(event) => event.preventDefault()}
        onclick={() => choose(command)}
        {@attach command === active ? reveal : undefined}
      >
        {command.label}
        {#if command.key}<kbd aria-hidden="true">{command.key}</kbd>{/if}
      </button>
    {/each}
  </div>
  {#if !results.length}<div role="status">0 / {commands.length}</div>{/if}
</dialog>

<style>
  dialog {
    width: min(400px, 100% - 28px);
    max-width: none;
    margin: min(12dvh, 92px) auto auto;
    border: 1px solid var(--line);
    background: var(--pad);
    color: var(--fg);
  }
  dialog::backdrop {
    background: rgb(0 15 20 / 25%);
  }
  input {
    display: block;
    width: 100%;
    height: 46px;
    padding: 0 16px;
    background: var(--input-bg);
    font-size: 16px;
  }
  [role="listbox"] {
    max-height: clamp(44px, round(down, 82dvh - 48px, 44px), 352px);
    overflow-y: auto;
    overscroll-behavior: contain;
    scrollbar-width: thin;
  }
  button,
  [role="status"] {
    display: flex;
    align-items: center;
    justify-content: space-between;
    width: 100%;
    height: 44px;
    padding: 0 16px;
  }
  button:hover {
    background: var(--hover);
  }
  button[aria-selected="true"] {
    background: var(--track);
    color: var(--focus);
  }
  kbd,
  [role="status"] {
    color: var(--quiet);
    font: inherit;
  }
</style>
