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
  const columns = $derived(map.panelMetrics.columns);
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
          aria-current={field >= 0 ? "true" : undefined}
          aria-label="Field {activeFieldName}"
          title={activeFieldName}
          onclick={() => map.showProperties("field")}
        >
          Field <span class="identifier">{activeFieldName}</span>
        </button>
      {/if}
      <button
        class={["scope", { active: field < 0 }]}
        aria-current={field < 0 ? "true" : undefined}
        aria-label="Register properties"
        onclick={() => map.showProperties("register")}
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
      <button class="close" aria-label="Close" title="Close" onclick={() => map.hideProperties()}>
        ×
      </button>
    </div>
  </div>
  <div class={["body", { columns }]}>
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
    <div class="behavior">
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
        <div class="effects" inert={isEnum}>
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
    container-type: inline-size;
    margin: 6px 0;
    padding: 0 8px 7px;
    border-top: 1px solid var(--line-subtle);
    font-size: 13px;
    --label: 98px;
    --control: 26px;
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
    height: 32px;
    justify-content: space-between;
  }
  .scopes {
    min-width: 0;
    height: 100%;
  }
  .scope {
    min-width: 64px;
    height: 100%;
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
    height: 100%;
  }
  .head-actions button {
    height: 100%;
    padding-inline: 6px;
  }
  .remove {
    color: var(--bad);
  }
  .close {
    min-width: 40px;
    font-size: 19px;
    text-align: center;
  }
  button:hover:not(:disabled) {
    background: var(--hover);
  }
  .body {
    padding-top: 5px;
  }
  .columns {
    display: grid;
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
    column-gap: 32px;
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
    --box: 0 7px;
    width: 100%;
    height: var(--control);
    border-radius: 3px;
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
  select:focus-visible,
  button:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }
  .enum {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-inline: 7px;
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
  .columns .behavior:has(.effects) {
    --label: 64px;
  }
  .columns .effects {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
  }
  .flags {
    height: var(--row);
    gap: 16px;
  }
  .flag {
    display: flex;
    align-items: center;
    gap: 6px;
    height: var(--control);
    white-space: nowrap;
  }
  .flag::before {
    display: grid;
    flex: none;
    place-content: center;
    width: 14px;
    height: 14px;
    border-radius: 3px;
    box-shadow: inset 0 0 0 1px var(--line-strong);
    content: "";
  }
  .flag[aria-pressed="mixed"] {
    min-width: 0;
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
    flex: 1;
    max-width: 280px;
  }
  .others {
    display: flex;
    align-items: center;
    grid-column: 1/-1;
    min-width: 0;
    height: var(--row);
  }
  [inert],
  :disabled {
    opacity: 0.6;
    cursor: default;
  }
  @media (width <= 1100px) {
    .panel {
      font-size: 12.5px;
    }
  }
  @media (width < 720px) {
    .panel {
      padding-inline: 4px;
      --control: 32px;
      --label: 86px;
    }
    .head {
      height: 40px;
    }
    .enum {
      padding-inline: 6px;
    }
    .flags {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      height: calc(2 * var(--row));
      gap: 0;
    }
    .flag:first-child {
      grid-column: 1/-1;
    }
  }
  @container (width < 450px) {
    .scope .identifier,
    .suffix {
      display: none;
    }
    .scope {
      min-width: 0;
      padding-inline: 3px;
    }
    .flags {
      gap: 4px;
      font-size: 12px;
    }
    .flag {
      gap: 4px;
    }
  }
</style>
