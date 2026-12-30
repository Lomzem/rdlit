<script lang="ts">
  import { Others, ValueBox } from "#features/edit";
  import { codeOf, softwareOf, type Sheet } from "#features/compile";
  import { grouped, PAGE_SIZE } from "#lib/ui/commands.ts";
  import CommandMenu from "#lib/ui/command-menu.svelte";
  import { enumCommands } from "./enum-commands.ts";
  import EnumForm from "./enum-form.svelte";
  import type { MapState } from "./map.svelte.ts";

  const reads = { "": "Unchanged", rclr: "Clear", rset: "Set", ruser: "User-defined" };
  const writes = {
    "": "Write value",
    woclr: "Clear on 1",
    woset: "Set on 1",
    wot: "Toggle on 1",
    wzc: "Clear on 0",
    wzs: "Set on 0",
    wzt: "Toggle on 0",
    wclr: "Clear",
    wset: "Set",
    wuser: "User-defined",
  };

  /** `field` is -1 for the register. */
  let { map, sheet, node, field }: { map: MapState; sheet: Sheet; node: number; field: number } =
    $props();

  const { editing } = $derived(map.host);
  const moves = $derived(map.panelMoves);
  const settings = $derived(sheet.settings({ node, field }));
  const currentField = $derived(field < 0 ? undefined : map.fieldsOf(node)[field]);
  const software = $derived(currentField && softwareOf(currentField.software));
  const canWrite = $derived(currentField?.hardware === "w" || currentField?.hardware === "rw");
  const fieldCount = $derived(sheet.fieldCount(node));
  const activeFieldIndex = $derived(
    field >= 0 ? field : Math.max(0, map.host.selected?.field ?? 0),
  );
  const activeFieldName = $derived(
    fieldCount > 0 ? sheet.field(node, Math.min(activeFieldIndex, fieldCount - 1)).name : "",
  );

  const encode = $derived(settings.get("encode"));
  const isEnum = $derived(field >= 0 && map.editsEnum);

  const known = $derived(field < 0 ? undefined : map.host.enumsOf({ node, field }));
  const enums = $derived.by(() => {
    const { assign, actions } = enumCommands(map, field, known, encode, "panel");
    return assign.length + actions.length > PAGE_SIZE
      ? grouped(actions, assign)
      : grouped(assign, actions);
  });

  function changeEffect(key: "onread" | "onwrite", value: string) {
    if (!software) return;
    const code = codeOf({ ...software, [key]: value || undefined });
    editing.set({ field, key: "software" }, code);
  }
</script>

{#snippet choice(
  key: "onread" | "onwrite" | "accesswidth",
  label: string,
  options: Readonly<Record<string, string>>,
  enabled = true,
)}
  {const current = $derived(
    key === "accesswidth"
      ? (settings.get(key) ?? "")
      : (software?.[key] ?? settings.get(key) ?? ""),
  )}
  <label class="line">
    <span>{label}</span>
    <select
      data-key={key}
      disabled={!editing.canEdit || !enabled}
      value={current}
      onchange={({ currentTarget }) => {
        const value = currentTarget.value;
        currentTarget.value = current;
        if (key === "accesswidth") editing.setProperty(field, key, value || undefined);
        else changeEffect(key, value);
      }}
    >
      {#each Object.entries(options) as [value, name] (value)}
        <option {value}>{!enabled && !value ? "No access" : name}</option>
      {/each}
      {#if !(current in options)}
        <option value={current}>{current}</option>
      {/if}
    </select>
  </label>
{/snippet}

{#snippet toggle(key: string, label: string, disabled = false)}
  {const value = $derived(settings.get(key))}
  {const signal = $derived(value && value !== "true" ? value : undefined)}
  <button
    class="flag"
    aria-label={label}
    aria-describedby={signal ? `flag-${key}-signal` : undefined}
    data-key={key}
    aria-pressed={signal ? "mixed" : value === "true"}
    disabled={!editing.canEdit || disabled}
    onclick={() => editing.setProperty(field, key, value === undefined ? "true" : undefined)}
  >
    {label}
    {#if signal}
      <span id="flag-{key}-signal" class="identifier name" title={signal}>{signal}</span>
    {/if}
  </button>
{/snippet}

<div
  class="panel"
  role="group"
  data-field-row={field}
  data-panel
  aria-label={field < 0 ? "Register properties" : "Field properties"}
>
  <div class="head">
    <div class="scopes">
      {#if fieldCount > 0}
        <button
          class={["scope field-scope", { active: field >= 0 }]}
          data-keeps-draft
          aria-current={field >= 0 ? "true" : undefined}
          aria-label="Field {activeFieldName}"
          title={activeFieldName}
          onclick={() => map.changeProperties("field")}
        >
          Field <span class="identifier">{activeFieldName}</span>
        </button>
      {/if}
      <button
        class={["scope", { active: field < 0 }]}
        data-keeps-draft
        aria-current={field < 0 ? "true" : undefined}
        aria-label="Register properties"
        onclick={() => map.changeProperties("register")}
      >
        Register <span class="identifier">{sheet.name(node)}</span>
      </button>
    </div>
    <div class="head-actions">
      {#if field >= 0 && map.host.canEdit}
        <button
          class="remove"
          aria-label="Remove field"
          onclick={() => map.host.arranging.removeField(field)}
        >
          Remove <span class="suffix">field</span>
        </button>
      {/if}
      <button
        class="close"
        data-keeps-draft
        aria-label="Close"
        title="Close"
        onclick={() => map.changeProperties("closed")}
      >
        ×
      </button>
    </div>
  </div>
  <div class="body">
    <div>
      <label class="line">
        <span>Identifier</span>
        <span class="well identifier">
          <ValueBox
            {editing}
            box={{ field, key: field < 0 ? "name" : "field" }}
            value={sheet.nameOf({ node, field })}
            label="Identifier"
          />
        </span>
      </label>
      <label class="line">
        <span>Display name</span>
        <span class="well">
          <ValueBox
            {editing}
            box={{ field, key: "displayName" }}
            value={settings.get("name") ?? ""}
            label="Display name"
          />
        </span>
      </label>
      <label class="line">
        <span>Description</span>
        <span class="well">
          <ValueBox
            {editing}
            box={{ field, key: "desc" }}
            value={settings.get("desc") ?? ""}
            label="Description"
          />
        </span>
      </label>
    </div>
    <div>
      {#if isEnum}
        <EnumForm {map} {field} />
      {:else if field >= 0}
        <div class="line">
          <span>Enum</span>
          <span>
            {#key field}
              <CommandMenu
                searchChoices
                commands={enums}
                after="none"
                isReady={known !== undefined}
                onopen={map.host.ask}
              >
                {#snippet trigger({ props })}
                  <button
                    {...props}
                    class="enum"
                    data-key="encode"
                    aria-label="Enum encoding {encode ?? ''}"
                    title={encode}
                    disabled={!editing.canEdit}
                  >
                    <span class="name">{encode ?? "—"}</span>
                    <span class="chev">⌄</span>
                  </button>
                {/snippet}
              </CommandMenu>
            {/key}
          </span>
        </div>
      {/if}
      {#if software}
        <div inert={isEnum}>
          {@render choice("onread", "On read", reads, software.sw.startsWith("r"))}
          {@render choice("onwrite", "On write", writes, software.sw.includes("w"))}
        </div>
        <div class="flags" inert={isEnum}>
          {@render toggle("we", "Hardware write enable", !canWrite && !settings.has("we"))}
          {@render toggle("counter", "Counter", settings.has("intr"))}
          {@render toggle("intr", "Interrupt", settings.has("counter"))}
        </div>
      {:else}
        <div class="access">
          {@render choice("accesswidth", "Access width", {
            "": "Default",
            "8": "8 bits",
            "16": "16 bits",
            "32": "32 bits",
            "64": "64 bits",
          })}
          {@render toggle("shared", "Shared")}
        </div>
      {/if}
    </div>
    {#if moves.length > 0}
      <span class="others"><Others parts={moves} measure={map.measureOthers} /></span>
    {/if}
  </div>
</div>

<style>
  .panel {
    container: properties / inline-size;
    font-size: 14px;
    --label: 104px;
    --control: 38px;
    --row: 48px;
  }
  .head,
  .scopes,
  .head-actions,
  .flags,
  .access {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .head {
    min-height: 44px;
    justify-content: space-between;
    border-bottom: 1px solid var(--line);
  }
  .scopes {
    min-width: 0;
  }
  .scope {
    flex: 1;
    min-width: 64px;
    max-width: max-content;
    height: 44px;
    padding-inline: 6px;
    overflow: hidden;
    color: var(--quiet);
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .field-scope {
    padding-left: 2px;
  }
  .identifier {
    font-family: var(--font-source);
  }
  .scope.active {
    box-shadow: inset 0 -2px var(--focus);
    color: var(--focus);
    font-weight: 600;
  }
  .head-actions {
    flex: none;
  }
  .head-actions button {
    height: 44px;
    padding-inline: 6px;
  }
  .remove {
    color: var(--bad);
  }
  .close {
    min-width: 44px;
    font-size: 21px;
    text-align: center;
  }
  button:hover:not(:disabled) {
    background: var(--hover);
  }
  .body {
    padding-top: 10px;
  }
  .line {
    display: grid;
    grid-template-columns: var(--label) minmax(0, 1fr);
    align-items: center;
    height: var(--row);
    color: var(--quiet);
  }
  .line > span:first-child {
    padding-left: 2px;
    white-space: nowrap;
  }
  .well,
  select,
  .enum {
    --box: 0 8px;
    width: 100%;
    height: var(--control);
    box-shadow: inset 0 0 0 1px var(--line);
    background: var(--input-bg);
    color: var(--fg);
  }
  .well:hover,
  select:hover:not(:disabled),
  .enum:hover:not(:disabled) {
    box-shadow: inset 0 0 0 1px var(--line-strong);
  }
  select {
    padding-inline: 4px;
    cursor: pointer;
    font: inherit;
  }
  .enum {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-inline: 8px;
    gap: 8px;
    white-space: nowrap;
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .chev {
    color: var(--quiet);
  }
  .flags,
  .access {
    flex-wrap: wrap;
    gap: 0 20px;
  }
  .flag {
    display: flex;
    align-items: center;
    min-width: 0;
    gap: 8px;
    min-height: 44px;
    white-space: nowrap;
  }
  .flag:first-child {
    flex-basis: 100%;
  }
  .flag::before {
    display: grid;
    flex: none;
    place-content: center;
    width: 16px;
    height: 16px;
    box-shadow: inset 0 0 0 1px var(--line-strong);
    content: "";
  }
  .flag[aria-pressed="mixed"]::before {
    content: "−";
  }
  .flag[aria-pressed="true"]::before {
    background: var(--focus);
    color: var(--focus-ink);
    content: "✓";
  }
  .access .line {
    flex: 1 0 220px;
  }
  .others {
    display: flex;
    align-items: center;
    grid-column: 1/-1;
    min-width: 0;
    min-height: 32px;
    font-size: 13px;
  }
  [inert],
  :disabled {
    opacity: 0.6;
    cursor: default;
  }
  @media (any-pointer: coarse) {
    .panel {
      --control: 44px;
      --row: 52px;
    }
  }
  @container properties (width >= 680px) {
    .body {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      column-gap: 32px;
    }
  }
  @container properties (width < 500px) {
    .scope .identifier,
    .suffix {
      display: none;
    }
  }
  @container properties (width < 340px) {
    .head,
    .scopes {
      gap: 0;
    }
    .body {
      --label: 90px;
      font-size: 13px;
    }
  }
</style>
