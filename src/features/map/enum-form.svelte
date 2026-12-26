<script lang="ts">
  import { Others, type EnumBox } from "#features/edit";
  import { focusControl } from "./cells.ts";
  import type { MapState } from "./map.svelte.ts";

  let { map, field }: { map: MapState; field: number } = $props();

  const { editing } = $derived(map.host);
  const form = $derived(editing.enumeration);
  /** A wide value takes more than the column of the bits. */
  const longest = $derived(Math.max(...form.rows.map(({ value }) => value.length)));

  let body = $state<HTMLElement>();

  function back() {
    void map.focusBox({ field, key: "encode" });
  }

  function set() {
    if (form.commit()) back();
  }

  function cancel() {
    form.close();
    back();
  }

  function keydown(event: KeyboardEvent) {
    const isBox = event.target instanceof HTMLInputElement;
    if (event.key !== "Escape" && !(event.key === "Enter" && isBox)) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") cancel();
    else set();
  }

  /** The focus goes to the name of the last value. */
  async function add() {
    form.add();
    await map.settled();
    focusControl(body?.lastElementChild?.querySelector<HTMLElement>("[data-part=name]"));
  }

  async function remove(row: number) {
    form.remove(row);
    await map.settled();
    const next = body?.children[Math.min(row, form.rows.length - 1)];
    focusControl(next?.querySelector<HTMLElement>("[data-part=name]"));
  }
</script>

{#snippet box(at: EnumBox, value: string, label: string)}
  <input
    {value}
    aria-label={label}
    aria-invalid={form.isWrong(at) || undefined}
    autocomplete="off"
    spellcheck="false"
    readonly={!editing.canEdit}
    data-key="encode"
    data-part={at.key}
    data-text
    data-last={(form.at.row === at.row && form.at.key === at.key) || undefined}
    onfocus={() => (form.at = at)}
    oninput={({ currentTarget }) => form.type(at, currentTarget.value)}
  />
{/snippet}

<div role="presentation" style:--digits="{longest}ch" onkeydown={keydown}>
  <div role="group" aria-label="Enum" data-key="encode">
    <div class="line head">
      <span>encode</span>
      {@render box({ row: -1, key: "name" }, form.name, "Enum name")}
    </div>
    <div class="values" style:--shown={map.panelRows - 3} bind:this={body}>
      {#each form.rows as { name, value }, row (row)}
        <div class="line">
          {@render box({ row, key: "value" }, value, `Value ${row}`)}
          {@render box({ row, key: "name" }, name, `Value ${row} name`)}
          {#if form.rows.length > 1 && editing.canEdit}
            <button aria-label="Remove {name || value}" onclick={() => remove(row)}>×</button>
          {/if}
        </div>
      {/each}
    </div>
    <div class="line">
      <div class="actions">
        {#if editing.canEdit}
          {#if form.canAdd}<button onclick={add}>+ Value</button>{/if}
          <button onclick={set}>Set</button>
        {/if}
        <button class="cancel" onclick={cancel}>Cancel</button>
        <span class="wrong" role="alert">{form.error ?? ""}</span>
        <span class="others" role="status">
          {#if form.error === undefined && form.also.length > 0}
            <Others parts={form.also} measure={map.measureOthers} />
          {/if}
        </span>
      </div>
    </div>
  </div>
</div>

<style>
  .values {
    height: calc(var(--shown) * var(--row));
    overflow: auto;
    scrollbar-width: none;
  }
  .line {
    display: grid;
    /* A long number moves in its box, so that the name keeps its room. */
    grid-template-columns: clamp(13%, var(--digits) + 10px, 36%) minmax(0, 1fr) auto;
    align-items: center;
    height: var(--row);
    color: var(--quiet);
    font-size: 14px;
  }
  .line.head {
    grid-template-columns: 13% minmax(0, 1fr);
  }
  .line > span {
    padding: 0 4px;
  }
  input {
    width: 100%;
    height: 100%;
    padding: 0 4px;
    background: transparent;
    color: var(--fg);
    font: inherit;
  }
  input:hover {
    background: var(--track);
  }
  input:focus {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }
  input[aria-invalid] {
    outline: 2px solid var(--bad);
    outline-offset: -2px;
  }
  .line > button {
    width: 32px;
    height: 100%;
    color: var(--quiet);
    text-align: center;
  }
  .actions {
    display: flex;
    grid-column: 1 / -1;
    gap: 19px;
    align-items: center;
    height: 100%;
    padding: 0 4px;
    color: var(--fg);
    white-space: nowrap;
  }
  .actions button {
    height: 100%;
  }
  button:hover {
    color: var(--focus);
  }
  button:focus-visible {
    color: var(--focus);
  }
  .cancel {
    color: var(--quiet);
  }
  .others {
    display: flex;
    flex: 1;
    min-width: 0;
    font-size: 13px;
  }
  .wrong {
    overflow: hidden;
    color: var(--bad);
    text-overflow: ellipsis;
  }
  @media (width <= 1100px) {
    .line {
      grid-template-columns: clamp(14%, var(--digits) + 4px, 36%) minmax(0, 1fr) auto;
      font-size: 13px;
    }
    .line.head {
      grid-template-columns: 14% minmax(0, 1fr);
    }
    .line > span,
    input,
    .actions {
      padding: 0 1px;
    }
    .actions {
      gap: 10px;
    }
  }
  @media (width < 720px) {
    .line {
      grid-template-columns: clamp(13%, var(--digits) + 4px, 36%) minmax(0, 1fr) auto;
      font-size: 12px;
    }
    .line.head {
      grid-template-columns: 13% minmax(0, 1fr);
    }
    .actions {
      gap: 14px;
    }
  }
</style>
