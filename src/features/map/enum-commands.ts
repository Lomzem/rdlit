import type { FieldEnums } from "#features/compile";
import { grouped, type Command } from "#lib/ui/commands.ts";
import type { MapState } from "./map.svelte.ts";

export function enumCommands(
  map: MapState,
  field: number,
  known: FieldEnums | undefined,
  encode: string | undefined,
  from: "row" | "panel",
): readonly Command[] {
  const { editing } = map.host;
  function setEnum(name: string | undefined) {
    editing.setProperty(field, "encode", name);
    return map.focusBox({ field, key: from === "row" ? "reset" : "encode" });
  }
  function editEnum(isNew: boolean) {
    editing.enumeration.show(field, isNew);
    return map.focusBox({ field, key: "encode" });
  }

  const others = known?.choices.filter((name) => name !== encode) ?? [];
  const assign = others.map((name) => ({
    value: `enum ${name}`,
    label: from === "row" ? `Assign ${name}` : name,
    onselect: () => setEnum(name),
  }));
  const actions: Command[] = [{ value: "new", label: "New enum", onselect: () => editEnum(true) }];
  if (encode !== undefined) {
    actions.push(
      { value: "edit", label: `Edit ${encode}`, onselect: () => editEnum(false) },
      {
        value: "none",
        label: from === "row" ? "Remove encoding" : "None",
        onselect: () => setEnum(undefined),
      },
    );
  }
  return from === "row" ? grouped(actions, assign) : grouped(assign, actions);
}
