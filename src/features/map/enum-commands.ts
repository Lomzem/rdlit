import { sharedText, type FieldEnums } from "#features/compile";
import type { Command } from "#lib/ui/commands.ts";
import type { MapState } from "./map.svelte.ts";

export function enumCommands(
  map: MapState,
  field: number,
  known: FieldEnums | undefined,
  encode: string | undefined,
  from: "row" | "panel",
) {
  const { editing } = map.host;
  function setEnum(name: string | undefined) {
    editing.setProperty(field, "encode", name);
    return map.focusBox({ field, key: from === "row" ? "reset" : "encode" });
  }
  const effect =
    from === "row" && known ? sharedText(known.sheet.sharedBy(known.at, "encode")) : undefined;
  const scope = effect ? { key: effect } : {};
  const others = known?.choices.filter((name) => name !== encode) ?? [];
  const assign = others.map((name) => ({
    ...scope,
    value: `enum ${name}`,
    typeahead: name,
    label: from === "row" ? `Assign ${name}` : name,
    onselect: () => setEnum(name),
  }));
  const actions: Command[] = [
    { value: "new", label: "New enum", ...scope, onselect: () => map.editEnum(field, true, from) },
  ];
  if (encode !== undefined) {
    actions.push(
      { value: "edit", label: `Edit ${encode}`, onselect: () => map.editEnum(field, false, from) },
      {
        ...scope,
        value: "none",
        label: from === "row" ? "Remove encoding" : "None",
        onselect: () => setEnum(undefined),
      },
    );
  }
  return { actions, assign };
}
