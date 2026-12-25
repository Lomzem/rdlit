<script lang="ts">
  import type { Attachment } from "svelte/attachments";
  import { Others } from "#features/edit";
  import type { Arranging } from "./arranging.svelte.ts";

  interface Props {
    arranging: Arranging;
    nameOf: (node: number) => string;
    onundo: () => void;
    oncancel: () => void;
    measure: (text: string) => number;
  }

  let { arranging, nameOf, onundo, oncancel, measure }: Props = $props();

  let boxes = $state<Record<"name" | "address", HTMLInputElement | undefined>>({
    name: undefined,
    address: undefined,
  });
  let apply = $state<HTMLButtonElement>();

  const { prompt, chosen, push } = $derived(arranging);
  const count = $derived(`${chosen.length} register${chosen.length === 1 ? "" : "s"}`);
  const first = $derived(nameOf(chosen[0] ?? -1));
  const last = $derived(nameOf(chosen.at(-1) ?? -1));

  const takeFocus: Attachment<HTMLElement> = (control) => {
    control.focus({ preventScroll: true });
    if (control instanceof HTMLInputElement) control.select();
  };

  async function add() {
    await arranging.addRegister();
    const box = arranging.wrong && boxes[arranging.wrong.wrong];
    box?.focus();
    box?.select();
  }

  /** The first Enter only shows what the second one does. */
  function enterAddress(event: KeyboardEvent) {
    if (event.key !== "Enter") return;
    event.preventDefault();
    apply?.focus();
  }

  function enterRegister(event: KeyboardEvent) {
    if (event.key !== "Enter") return;
    event.preventDefault();
    add();
  }

  /** A draft in the open register stays while the user goes to the strip, and ends after it. */
  function leave({ relatedTarget, currentTarget }: FocusEvent & { currentTarget: HTMLElement }) {
    const isInside = relatedTarget instanceof Node && currentTarget.contains(relatedTarget);
    if (push && !isInside) arranging.leavePush();
  }
</script>

{#snippet cancel()}
  <button onclick={oncancel}>Cancel</button>
{/snippet}

<div class="strip" role="group" aria-label="Command" data-keeps-draft onfocusout={leave}>
  <div class={["fact", { wrong: push && !prompt }]} aria-live="polite">
    {#if prompt?.kind === "add"}
      <span>Register</span>
      <input
        bind:this={boxes.name}
        aria-label="Register name"
        aria-invalid={arranging.wrong?.wrong === "name" ? "true" : undefined}
        autocomplete="off"
        spellcheck="false"
        value={prompt.name}
        oninput={({ currentTarget }) => arranging.answer({ name: currentTarget.value })}
        onkeydown={enterRegister}
        {@attach takeFocus}
      />
      <span>@</span>
      <input
        bind:this={boxes.address}
        aria-label="New address"
        aria-invalid={arranging.wrong?.wrong === "address" ? "true" : undefined}
        autocomplete="off"
        spellcheck="false"
        value={prompt.address}
        oninput={({ currentTarget }) => arranging.answer({ address: currentTarget.value })}
        onkeydown={enterRegister}
      />
      {#if arranging.wrong ?? arranging.error}
        <small role="alert">{arranging.wrong?.error ?? arranging.error}</small>
      {/if}
    {:else if prompt?.kind === "move"}
      <span>Move {chosen.length}</span><span>→</span>
      <input
        class="destination"
        aria-label="Destination address"
        aria-invalid={arranging.error === undefined ? undefined : "true"}
        autocomplete="off"
        spellcheck="false"
        value={prompt.address}
        oninput={({ currentTarget }) => arranging.answer({ address: currentTarget.value })}
        onkeydown={enterAddress}
        {@attach takeFocus}
      />
      <small role="alert">{arranging.error ?? arranging.owner ?? ""}</small>
    {:else if prompt?.kind === "delete"}
      <span>Delete {count}</span><span>·</span>
      <span>{first} {chosen.length > 1 ? "…" : ""}</span>
      {#each arranging.losses as loss, index (index)}
        <span>·</span><span>{loss}</span>
      {/each}
    {:else if prompt?.kind === "drag"}
      <span>{prompt.from}</span><span>→</span><span>{prompt.to ?? ""}</span>
    {:else if prompt?.kind === "said"}
      <span class={{ wrong: prompt.isWrong }}>{prompt.text}</span>
    {:else if prompt?.kind === "folder"}
      <span></span>
    {:else if chosen.length > 0}
      <b>{count}</b>
      <span>{first} {first === last ? "" : `→ ${last}`}</span>
    {:else if push}
      <span>{push.name}</span><span>{push.from} → {push.to}</span>
    {/if}
    {#if arranging.shared.length > 0 && prompt?.kind !== "said"}
      <Others parts={arranging.shared} {measure} />
    {/if}
  </div>
  <div class="actions">
    {#if prompt?.kind === "add"}
      <button onclick={add}>Add</button>
      {@render cancel()}
    {:else if prompt?.kind === "move"}
      <button
        bind:this={apply}
        disabled={arranging.error !== undefined}
        onclick={() => arranging.move()}
      >
        {arranging.pushText ?? "Move"}
      </button>
      {@render cancel()}
    {:else if prompt?.kind === "delete"}
      <button onclick={() => arranging.delete()} {@attach takeFocus}>Delete</button>
      {@render cancel()}
    {:else if prompt?.kind === "folder"}
      <button onclick={oncancel}>Cancel <kbd>Esc</kbd></button>
    {:else if prompt?.kind === "drag"}
      <span class={{ wrong: arranging.isBadTarget }}>
        {#if prompt.to !== undefined}
          {arranging.isBadTarget
            ? "Invalid destination"
            : `${prompt.isFolder ? "Merge" : "Move"} ${chosen.length}`}
        {/if}
      </span>
    {:else if prompt?.kind === "said"}
      {#if prompt.canUndo}
        <button onclick={onundo}>Undo <span class="sign">↶</span></button>
      {/if}
    {:else if chosen.length > 0}
      {#if chosen.length === 1}
        <button onclick={() => arranging.askRegister(chosen[0])}>+ After</button>
      {/if}
      <button onclick={() => arranging.askFolder()}>Folder…</button>
      <button onclick={() => arranging.askAddress()}>Address…</button>
      <button onclick={() => arranging.askDelete()}>Delete</button>
      <button aria-label="Cancel selection" onclick={oncancel}>×</button>
    {:else if push}
      <button data-push onclick={() => arranging.pushAway()}>{push.text}</button>
      {@render cancel()}
    {/if}
  </div>
</div>

<style>
  .strip {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 12px;
    align-items: center;
    height: 100%;
    padding: 6px 0 20px;
    font-size: 15px;
    line-height: 21px;
  }
  .fact {
    display: flex;
    flex-wrap: wrap;
    gap: 0 15px;
    align-items: center;
    min-width: 0;
  }
  .fact > span {
    min-width: 0;
    overflow-wrap: anywhere;
  }
  b {
    font-weight: 600;
  }
  .sign {
    margin-left: 11px;
  }
  .wrong,
  small {
    color: var(--bad);
  }
  small {
    flex: 0 0 100%;
    font-size: 13px;
    line-height: 19px;
  }
  small:empty {
    display: none;
  }
  input {
    width: 145px;
    height: 36px;
    padding: 0 7px;
    background: var(--pad);
  }
  input:focus {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }
  input[aria-invalid] {
    outline: 2px solid var(--bad);
    outline-offset: -2px;
  }
  .actions {
    display: flex;
    white-space: nowrap;
  }
  .actions > * {
    padding: 0 12px;
  }
  .actions > :last-child {
    padding-right: 2px;
  }
  button {
    height: 40px;
    color: var(--focus);
  }
  button:disabled {
    color: var(--quiet);
  }
  kbd {
    margin-left: 11px;
    font: inherit;
  }
  @media (height <= 600px) and (width >= 720px) {
    .strip {
      padding-block: 5px;
    }
  }
  @media (width < 720px) {
    .strip {
      grid-template-columns: minmax(0, 1fr);
      gap: 5px;
      align-content: center;
      padding-bottom: 8px;
      font-size: 14px;
    }
    .fact {
      gap: 0 14px;
    }
    input:not(.destination) {
      width: 106px;
    }
    .actions {
      flex-wrap: wrap;
      gap: 8px;
    }
    .actions > * {
      padding: 0 5px;
    }
    button {
      height: 44px;
    }
  }
</style>
