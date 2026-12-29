<script lang="ts">
  import { Others, type EnumBox } from "#features/edit";
  import { focusControl } from "./cells.ts";
  import type { MapState } from "./map.svelte.ts";

  let { map, field }: { map: MapState; field: number } = $props();

  const { editing } = $derived(map.host);
  const form = $derived(editing.enumeration);
  const canChange = $derived(editing.canEdit && !form.isWaiting);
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

  function keydown(event: KeyboardEvent & { currentTarget: HTMLElement }) {
    const { target, key } = event;
    if (!(target instanceof HTMLInputElement)) return;
    if (event.isComposing || key === "Enter") event.stopPropagation();
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (key === "Enter") {
      event.preventDefault();
      if (event.repeat || !canChange) return;
      if (event.shiftKey) void add();
      else set();
      return;
    }
    if (event.shiftKey || (key !== "ArrowUp" && key !== "ArrowDown")) return;
    event.preventDefault();
    event.stopPropagation();
    const selector = `input[data-part="${form.at.key}"]`;
    const column = [...event.currentTarget.querySelectorAll<HTMLInputElement>(selector)];
    focusControl(column[column.indexOf(target) + (key === "ArrowUp" ? -1 : 1)]);
  }

  /** The focus goes to the name of the last value. */
  async function add() {
    if (!form.canAdd) return;
    const from = document.activeElement;
    form.add();
    await map.settled();
    if (document.activeElement !== from && document.activeElement !== document.body) return;
    focusControl(body?.lastElementChild?.querySelector<HTMLElement>("[data-part=name]"));
  }

  async function remove(row: number) {
    form.remove(row);
    await map.settled();
    const next = body?.children[Math.min(row, form.rows.length - 1)];
    focusControl(next?.querySelector<HTMLElement>("[data-part=name]"));
  }
</script>

{#snippet box(at: EnumBox, value: string, label: string, extra: string)}
  <input
    class={extra || undefined}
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
  <div role="group" aria-label="Enum" aria-busy={form.isWaiting} data-key="encode">
    <div class="line head">
      <span>encode</span>
      {@render box({ row: -1, key: "name" }, form.name, "Enum name", "")}
    </div>
    <div class="enum-well">
      <div class="values" style:--shown={map.panelMetrics.enumRows} bind:this={body}>
        {#each form.rows as { name, value }, row (row)}
          <div class="enum-row">
            {@render box({ row, key: "value" }, value, `Value ${row}`, "mono")}
            {@render box({ row, key: "name" }, name, `Value ${row} name`, "")}
            {#if form.rows.length > 1 && editing.canEdit}
              <button class="drop" aria-label="Remove {name || value}" onclick={() => remove(row)}>
                ×
              </button>
            {/if}
          </div>
        {/each}
      </div>
      <div class="enum-actions">
        {#if editing.canEdit}
          <button class="primary" disabled={!canChange} onclick={set}>Set</button>
          {#if form.canAdd}
            <button
              class="secondary"
              disabled={!canChange}
              aria-keyshortcuts="Shift+Enter"
              onclick={add}
            >
              + Value <kbd aria-hidden="true">Shift ↵</kbd>
            </button>
          {/if}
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
  .line.head {
    display: grid;
    grid-template-columns: 64px minmax(0, 1fr);
    align-items: center;
    height: var(--row);
    color: var(--quiet);
    font-size: 13px;
  }
  .line.head > span:first-child {
    padding: 0 6px 0 2px;
    white-space: nowrap;
  }
  .enum-well {
    --enum-row: 30px;
    margin: 4px 0;
    padding: 4px 6px;
    border: 1px solid var(--line);
    border-left: 2px solid var(--line-strong);
    background: var(--well);
  }
  .values {
    height: calc(var(--shown) * var(--enum-row));
    overflow: auto;
    scrollbar-width: none;
  }
  .enum-row {
    display: grid;
    grid-template-columns: clamp(68px, var(--digits) + 18px, 38%) minmax(0, 1fr) 26px;
    gap: 6px;
    align-items: center;
    height: var(--enum-row);
    font-size: 13px;
  }
  input {
    width: 100%;
    height: 24px;
    padding: 0 7px;
    box-shadow: inset 0 0 0 1px var(--line);
    background: var(--input-bg);
    color: var(--fg);
    font: inherit;
  }
  input.mono {
    font-family: var(--font-source);
    font-size: 12.5px;
  }
  input:hover {
    box-shadow: inset 0 0 0 1px var(--line-strong);
  }
  input:focus {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }
  input[aria-invalid] {
    outline: 2px solid var(--bad);
    outline-offset: -2px;
  }
  .drop {
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    color: var(--quiet);
    font-size: 17px;
    text-align: center;
  }
  .drop:hover {
    background: var(--hover);
    color: var(--bad);
  }
  .enum-actions {
    display: flex;
    gap: 8px;
    align-items: center;
    height: 29px;
    margin-top: 4px;
    padding-top: 4px;
    border-top: 1px solid var(--line-subtle);
    color: var(--fg);
    font-size: 13px;
    white-space: nowrap;
  }
  .primary {
    flex: none;
    height: 24px;
    padding: 0 12px;
    background: var(--focus);
    color: var(--focus-ink);
    font-weight: 600;
  }
  .primary:hover {
    box-shadow: inset 0 0 0 1px var(--fg);
  }
  .primary:focus-visible {
    outline-color: var(--focus-ink);
    outline-offset: -4px;
  }
  .secondary {
    flex: none;
    height: 24px;
    padding: 0 8px;
    border: 1px solid var(--line-strong);
    background: var(--input-bg);
    color: var(--fg);
  }
  .secondary:hover {
    border-color: var(--focus);
    color: var(--focus);
  }
  kbd {
    color: var(--quiet);
    font: inherit;
  }
  @container (width < 310px) {
    kbd {
      display: none;
    }
  }
  .cancel {
    flex: none;
    height: 24px;
    padding: 0 6px;
    color: var(--quiet);
  }
  .cancel:hover {
    color: var(--fg);
  }
  .others {
    display: flex;
    flex: 1;
    min-width: 0;
    font-size: 12.5px;
  }
  .wrong:not(:empty) + .others {
    display: none;
  }
  .wrong {
    overflow: hidden;
    color: var(--bad);
    font-size: 12.5px;
    text-overflow: ellipsis;
  }
  @media (width <= 1100px) {
    .line.head {
      grid-template-columns: 56px minmax(0, 1fr);
      font-size: 12.5px;
    }
    .enum-row {
      font-size: 12.5px;
    }
    .enum-actions {
      gap: 6px;
      font-size: 12.5px;
    }
  }
  @media (width < 720px) {
    .line.head {
      grid-template-columns: 50px minmax(0, 1fr);
      font-size: 12px;
    }
    .enum-well {
      --enum-row: var(--row);
    }
    .enum-row {
      grid-template-columns: clamp(60px, var(--digits) + 14px, 36%) minmax(0, 1fr) 40px;
      gap: 4px;
      font-size: 12px;
    }
    input {
      height: 30px;
      padding: 0 6px;
    }
    input.mono {
      font-size: 11.5px;
    }
    .drop {
      width: 40px;
      height: var(--enum-row);
      font-size: 20px;
    }
    .enum-actions {
      gap: 6px;
      height: 37px;
      font-size: 12px;
    }
    .primary {
      height: 32px;
      padding: 0 9px;
    }
    .secondary {
      height: 32px;
      padding: 0 6px;
    }
    .cancel {
      height: 32px;
      padding: 0 4px;
    }
  }
  @container (width < 270px) {
    .enum-actions {
      gap: 4px;
    }
    .primary {
      padding-inline: 7px;
    }
    .secondary {
      padding-inline: 4px;
    }
    .wrong {
      font-size: 12px;
    }
  }
</style>
