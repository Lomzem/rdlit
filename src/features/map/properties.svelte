<script lang="ts">
  import { Others, ValueBox } from "#features/edit";
  import type { Sheet } from "#features/compile";
  import CommandMenu, { type Command } from "#lib/ui/command-menu.svelte";
  import EnumForm from "./enum-form.svelte";
  import type { MapState } from "./map.svelte.ts";

  type Choices = Readonly<Record<string, readonly string[]>>;
  const ofRegister: Choices = { accesswidth: ["32", "16", "8"], shared: ["true"] };
  const ofField: Choices = {
    onread: ["rclr", "rset"],
    onwrite: ["woclr", "woset"],
    we: ["true"],
    counter: ["true"],
    intr: ["true"],
  };

  /** `field` is -1 for the register. */
  let { map, sheet, node, field }: { map: MapState; sheet: Sheet; node: number; field: number } =
    $props();

  const { editing } = $derived(map.host);
  const moves = $derived(map.panelMoves);
  const settings = $derived(sheet.settings({ node, field }));
  const choices = $derived(field < 0 ? ofRegister : ofField);
  const fieldCount = $derived(sheet.fieldCount(node));
  const activeFieldIndex = $derived(
    field >= 0 ? field : Math.max(0, map.host.selected?.field ?? 0),
  );
  const activeFieldName = $derived(
    fieldCount > 0 ? sheet.field(node, Math.min(activeFieldIndex, fieldCount - 1)).name : "",
  );

  const encode = $derived(settings.get("encode"));
  const isEnum = $derived(field >= 0 && map.editsEnum);

  function setEnum(name: string | undefined) {
    editing.setProperty(field, "encode", name);
    return map.focusBox({ field, key: "encode" });
  }

  function editEnum(isNew: boolean) {
    editing.enumeration.show(field, isNew);
    return map.focusBox({ field, key: "encode" });
  }

  const known = $derived(field < 0 ? undefined : map.host.enumsOf({ node, field }));
  const enums = $derived.by((): readonly Command[] => {
    const others = known?.choices.filter((name) => name !== encode) ?? [];
    return [
      ...others.map((name) => ({
        value: `enum ${name}`,
        label: name,
        onselect: () => setEnum(name),
      })),
      {
        value: "new",
        label: "New enum",
        startsGroup: others.length > 0,
        onselect: () => editEnum(true),
      },
      ...(encode === undefined
        ? []
        : [
            { value: "edit", label: `Edit ${encode}`, onselect: () => editEnum(false) },
            { value: "none", label: "None", onselect: () => setEnum(undefined) },
          ]),
    ];
  });

  /** The first value, then the next ones, then none. */
  function turn(name: string) {
    const values = choices[name] ?? [];
    editing.setProperty(field, name, values[values.indexOf(settings.get(name) ?? "") + 1]);
  }
</script>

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
          title={activeFieldName}
          onclick={() => map.showProperties("field")}
        >
          {activeFieldName}
        </button>
        <span class="sep" aria-hidden="true"></span>
      {/if}
      <button
        class={["scope", { active: field < 0 }]}
        aria-current={field < 0 ? "true" : undefined}
        aria-label="Register properties"
        onclick={() => map.showProperties("register")}
      >
        Register
      </button>
    </div>
    <div class="head-actions">
      {#if field >= 0 && map.host.canEdit}
        <button class="remove" onclick={() => map.host.arranging.removeField(field)}>
          Remove field
        </button>
      {/if}
      <button class="close" onclick={() => map.hideProperties()}>Close</button>
    </div>
  </div>
  <div class="body">
    <div class="line">
      <span>desc</span>
      <span class="value well">
        <ValueBox
          {editing}
          box={{ field, key: "desc" }}
          value={settings.get("desc") ?? ""}
          label="Description"
        />
      </span>
    </div>
    {#if isEnum}
      <EnumForm {map} {field} />
    {:else if field >= 0}
      <div class="line">
        <span>encode</span>
        <span class="value">
          {#key field}
            <CommandMenu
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
                  aria-label="encode {encode ?? ''}"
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
    <div class={["line chips", { muted: isEnum }]} inert={isEnum}>
      <span>+</span>
      <div class="actions">
        {#each Object.keys(choices) as name (name)}
          <button
            class="chip"
            data-key={name}
            aria-pressed={settings.has(name)}
            aria-label={`${name} ${settings.get(name) ?? ""}`.trim()}
            disabled={!editing.canEdit}
            onclick={() => turn(name)}
          >
            {name}{#if settings.has(name) && settings.get(name) !== "true"}
              <span class="set">{settings.get(name)}</span>
            {/if}
          </button>
        {/each}
      </div>
    </div>
    {#if field >= 0 && map.host.canEdit && moves.length > 0}
      <div class="line">
        <span></span>
        <span class="others"><Others parts={moves} measure={map.measureOthers} /></span>
      </div>
    {/if}
  </div>
</div>

<style>
  .panel {
    container-type: inline-size;
    margin: 6px 0;
    padding: 0 8px 6px;
    border: 1px solid var(--line-strong);
    border-top: 2px solid var(--focus);
    background: var(--panel);
  }
  .head {
    display: flex;
    gap: 8px;
    align-items: center;
    justify-content: space-between;
    height: 32px;
    border-bottom: 1px solid var(--line);
    font-size: 14px;
  }
  .scopes {
    display: flex;
    flex: 1 1 auto;
    gap: 2px;
    align-items: stretch;
    min-width: 0;
    height: 100%;
  }
  .scope {
    display: inline-flex;
    flex: none;
    align-items: center;
    height: 100%;
    padding: 0 6px;
    color: var(--quiet);
    white-space: nowrap;
  }
  .scope:hover {
    color: var(--fg);
  }
  .field-scope {
    flex: 0 1 auto;
    min-width: 0;
    padding-left: 2px;
    overflow: hidden;
    display: block;
    text-overflow: ellipsis;
  }
  .scope.active {
    box-shadow: inset 0 -2px 0 var(--focus);
    color: var(--focus);
    font-weight: 600;
  }
  .sep {
    flex: none;
    align-self: center;
    width: 1px;
    height: 14px;
    background: var(--line);
  }
  .head-actions {
    display: flex;
    flex: none;
    gap: 16px;
    align-items: center;
    height: 100%;
    margin-left: auto;
    font-size: 13px;
  }
  .head-actions button {
    height: 100%;
    white-space: nowrap;
  }
  .head-actions button:hover {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  .remove {
    color: var(--bad);
  }
  .close {
    min-width: 40px;
    color: var(--fg);
    text-align: center;
  }
  .body {
    padding-top: 4px;
  }
  .line {
    display: grid;
    grid-template-columns: 64px minmax(0, 1fr);
    align-items: center;
    height: var(--row);
    color: var(--quiet);
    font-size: 13px;
  }
  .line > span:first-child {
    padding: 0 6px 0 2px;
    white-space: nowrap;
  }
  .value {
    display: flex;
    align-items: center;
    min-width: 0;
    height: 100%;
    color: var(--fg);
  }
  .well {
    --box: 0 7px;
    display: block;
    height: 24px;
    box-shadow: inset 0 0 0 1px var(--line);
    background: var(--input-bg);
  }
  .well:hover {
    box-shadow: inset 0 0 0 1px var(--line-strong);
  }
  .enum {
    display: inline-flex;
    gap: 8px;
    align-items: center;
    justify-content: space-between;
    min-width: 132px;
    max-width: 100%;
    height: 24px;
    padding: 0 7px;
    box-shadow: inset 0 0 0 1px var(--line);
    background: var(--input-bg);
    color: var(--fg);
    font-size: 13px;
    white-space: nowrap;
  }
  .enum:hover:not(:disabled) {
    box-shadow: inset 0 0 0 1px var(--line-strong);
  }
  .enum:focus-visible {
    outline: 2px solid var(--focus);
    outline-offset: -2px;
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .chev {
    flex: none;
    color: var(--quiet);
    font-size: 12px;
  }
  .actions {
    display: flex;
    gap: 5px;
    align-items: center;
    min-width: 0;
    height: 100%;
    color: var(--fg);
  }
  .chip {
    display: inline-flex;
    flex: none;
    align-items: center;
    height: 24px;
    padding: 0 7px;
    border: 1px solid var(--line);
    background: var(--input-bg);
    color: var(--fg);
    font-size: 12.5px;
    white-space: nowrap;
  }
  .chip:hover:not(:disabled) {
    border-color: var(--line-strong);
  }
  .chip[aria-pressed="true"] {
    border-color: var(--focus);
    background: var(--row-active);
    color: var(--focus);
    font-weight: 500;
  }
  .chip:focus-visible {
    outline-offset: 1px;
  }
  .set {
    margin-left: 4px;
    font-family: var(--font-source);
    font-size: 11.5px;
  }
  .muted {
    opacity: 0.65;
  }
  .muted .chip {
    background: var(--pad);
  }
  .others {
    display: flex;
    flex: 1;
    min-width: 0;
    font-size: 13px;
  }
  @media (width <= 1100px) {
    .line {
      grid-template-columns: 56px minmax(0, 1fr);
      font-size: 12.5px;
    }
    .actions {
      gap: 4px;
    }
    .chip {
      padding: 0 5px;
      font-size: 12px;
    }
    .set {
      margin-left: 3px;
      font-size: 11px;
    }
  }
  @media (width < 720px) {
    .panel {
      padding: 0 6px 6px;
    }
    .head {
      gap: 6px;
      height: 40px;
      font-size: 13px;
    }
    .head-actions {
      gap: 14px;
      font-size: 12px;
    }
    .close {
      min-width: 44px;
    }
    .line {
      grid-template-columns: 50px minmax(0, 1fr);
      font-size: 12px;
    }
    .well {
      --box: 0 6px;
      height: 30px;
    }
    .enum {
      height: 30px;
      padding: 0 6px;
      font-size: 12px;
    }
    .actions {
      gap: 3px;
    }
    .chip {
      height: 32px;
      padding: 0 4px;
      font-size: 11.5px;
    }
    .set {
      margin-left: 3px;
      font-size: 10.5px;
    }
  }
  @container (width < 380px) {
    .line.chips {
      grid-template-columns: 18px minmax(0, 1fr);
    }
  }
  @container (width < 300px) {
    .chip {
      flex-direction: column;
      justify-content: center;
      line-height: 13px;
    }
    .set {
      margin-left: 0;
    }
    .head-actions {
      gap: 10px;
    }
    .scope {
      padding-inline: 3px;
    }
  }
</style>
