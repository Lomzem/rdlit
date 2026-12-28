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
  const { phone } = $derived(map.frame);
  const settings = $derived(sheet.settings({ node, field }));
  const choices = $derived(field < 0 ? ofRegister : ofField);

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
  class={["panel", { edge: field < 0 }]}
  role="group"
  data-field-row={field}
  data-panel
  aria-label={field < 0 ? "Register properties" : "Field properties"}
>
  <div class="line">
    <span>desc</span>
    <span class="value">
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
  {:else}
    {#if field >= 0}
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
                  <span>⌄</span>
                </button>
              {/snippet}
            </CommandMenu>
          {/key}
        </span>
      </div>
    {/if}
    <div class="line">
      <span>+</span>
      <div class="actions">
        {#each Object.keys(choices) as name (name)}
          <button
            data-key={name}
            aria-pressed={settings.has(name)}
            aria-label={`${name} ${settings.get(name) ?? ""}`.trim()}
            disabled={!editing.canEdit}
            onclick={() => turn(name)}
          >
            {name}{#if settings.has(name)}<span class="set">{settings.get(name)}</span>{/if}
          </button>
        {/each}
      </div>
    </div>
    <div class="line">
      <span></span>
      <div class="actions">
        <button onclick={() => map.showProperties(field < 0 ? "field" : "register")}>
          {field < 0 ? "Field properties" : "Register properties"}
        </button>
        {#if field >= 0 && map.host.canEdit}
          <button class="remove" onclick={() => map.host.arranging.removeField(field)}>
            Remove field
          </button>
          {#if moves.length > 0 && !phone}
            <span class="others"><Others parts={moves} measure={map.measureOthers} /></span>
          {/if}
        {/if}
        <button class="close" onclick={() => map.hideProperties()}>Close</button>
      </div>
    </div>
    {#if moves.length > 0 && phone}
      <div class="line">
        <span></span>
        <span class="others"><Others parts={moves} measure={map.measureOthers} /></span>
      </div>
    {/if}
  {/if}
</div>

<style>
  .panel {
    background: var(--hover);
  }
  .edge {
    border-bottom: 1px solid var(--line);
  }
  .line {
    display: grid;
    grid-template-columns: 13% minmax(0, 1fr);
    align-items: center;
    height: var(--row);
    color: var(--quiet);
    font-size: 14px;
  }
  .line > * {
    padding: 0 4px;
  }
  .value {
    --box: 0 7px 0 4px;
    height: 100%;
    padding: 0;
    color: var(--fg);
  }
  .actions {
    display: flex;
    gap: 19px;
    align-items: center;
    height: 100%;
    color: var(--fg);
  }
  button {
    flex: none;
    height: 100%;
    white-space: nowrap;
  }
  button:hover {
    text-decoration: underline;
    text-underline-offset: 3px;
  }
  button:focus-visible,
  .on,
  [aria-pressed="true"] {
    color: var(--focus);
  }
  .on,
  [aria-pressed="true"] {
    text-decoration: underline;
    text-underline-offset: 4px;
  }
  .enum {
    display: flex;
    gap: 6px;
    align-items: center;
    max-width: 100%;
    padding: var(--box);
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .set {
    margin-left: 12px;
  }
  .others {
    display: flex;
    flex: 1;
    min-width: 0;
    font-size: 13px;
  }
  .close {
    margin-left: auto;
    color: var(--quiet);
  }
  .remove {
    color: var(--bad);
  }
  @media (width <= 1100px) {
    .line {
      grid-template-columns: 14% minmax(0, 1fr);
      font-size: 13px;
    }
    .line > * {
      padding: 0 1px;
    }
    .value {
      --box: 0 7px 0 1px;
      padding: 0;
    }
    .actions {
      gap: 10px;
    }
  }
  @media (width < 720px) {
    .line {
      grid-template-columns: 13% minmax(0, 1fr);
      font-size: 12px;
    }
    .actions {
      overflow: auto;
      scrollbar-width: none;
    }
    button {
      min-width: 24px;
    }
  }
</style>
