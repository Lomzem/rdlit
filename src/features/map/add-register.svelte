<script lang="ts">
  import type { Prompt } from "#features/arrange";
  import { Others } from "#features/edit";
  import type { MapState } from "./map.svelte.ts";

  let { map, prompt }: { map: MapState; prompt: Extract<Prompt, { kind: "add" }> } = $props();
  let name = $state<HTMLInputElement>();
  let address = $state<HTMLInputElement>();
  const { arranging, canEdit } = $derived(map.host);
  const { wrong, error } = $derived(arranging);

  async function add(event: SubmitEvent) {
    event.preventDefault();
    if (!canEdit || arranging.isBusy) return;
    await arranging.addRegister();
    if (!wrong) return;
    const box = wrong.wrong === "name" ? name : address;
    box?.focus({ preventScroll: true });
    box?.select();
  }
</script>

<form
  aria-label="Add register"
  onsubmit={add}
  bind:offsetHeight={map.insertHeight}
  {@attach map.revealInsertion}
>
  <label>
    Name
    <input
      bind:this={name}
      aria-label="New register name"
      aria-invalid={wrong?.wrong === "name" || undefined}
      aria-describedby={wrong?.wrong === "name" ? "register-error" : undefined}
      autocomplete="off"
      spellcheck="false"
      value={prompt.name}
      readonly={!canEdit || arranging.isBusy}
      oninput={({ currentTarget }) => arranging.answer({ name: currentTarget.value })}
      {@attach map.focusInsertion}
    />
  </label>
  <label>
    Address
    <input
      bind:this={address}
      aria-label="New address"
      aria-invalid={wrong?.wrong === "address" || undefined}
      aria-describedby={wrong?.wrong === "address" ? "register-error" : undefined}
      autocomplete="off"
      spellcheck="false"
      value={prompt.address}
      readonly={!canEdit || arranging.isBusy}
      oninput={({ currentTarget }) => arranging.answer({ address: currentTarget.value })}
    />
  </label>
  <div class="actions">
    <button type="submit" disabled={!canEdit || arranging.isBusy}>Add</button>
    <button type="button" onclick={() => map.cancelCommand()}>Cancel</button>
  </div>
  {#if wrong ?? error}
    <div id="register-error" role="alert">{wrong?.error ?? error}</div>
  {/if}
  {#if arranging.shared.length}
    <div role="status"><Others parts={arranging.shared} measure={map.measureFact} /></div>
  {/if}
</form>

<style>
  form {
    --control: 36px;
    display: grid;
    grid-template-columns: minmax(0, 220px) minmax(0, 156px) auto;
    align-items: end;
    gap: 8px 12px;
    padding: 10px 14px;
    background: var(--pad);
    border-block: 1px solid var(--line);
    border-top: 2px solid var(--focus);
  }
  label {
    display: grid;
    gap: 3px;
    color: var(--quiet);
    font-size: 13px;
    font-weight: 500;
  }
  input {
    min-width: 0;
    width: 100%;
    height: var(--control);
    padding: 0 7px;
    background: var(--input-bg);
    border: 1px solid var(--line-strong);
    font: 14px var(--font-source);
    color: var(--fg);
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
    gap: 6px;
  }
  button {
    height: var(--control);
    padding: 0 14px;
    color: var(--focus);
    font-weight: 500;
  }
  button[type="submit"] {
    color: var(--focus-ink);
    background: var(--focus);
    outline-color: var(--focus-ink);
    outline-offset: -4px;
    font-weight: 600;
  }
  button[type="submit"]:hover {
    background: color-mix(in srgb, var(--focus) 85%, var(--fg));
  }
  button[type="button"]:hover {
    background: var(--hover);
  }
  [role="alert"],
  [role="status"] {
    grid-column: 1 / -1;
    overflow-wrap: anywhere;
  }
  [role="alert"] {
    color: var(--bad);
    font-size: 14px;
  }
  [role="status"] {
    display: flex;
    min-width: 0;
    font-size: 15px;
  }
  @media (width < 720px) {
    form {
      --control: 44px;
      grid-template-columns: minmax(0, 1fr) minmax(130px, 1fr);
      gap: 8px;
      padding: 8px;
      font-size: 16px;
    }
    input {
      font-size: 16px;
    }
    [role="status"] {
      font-size: 14px;
    }
    .actions {
      grid-column: 1 / -1;
    }
  }
</style>
