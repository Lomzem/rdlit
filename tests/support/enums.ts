import type { Declaration, Declared, MapEdit, Sheet } from "#features/compile";

type EnumEdit = Extract<MapEdit, { kind: "enum" }>;

/** A new enum for a field, or a change of the one that it has, with what the page tells of it. */
export function enumEdit(
  sheet: Sheet,
  declared: (declaration: Declaration) => Declared,
  { field, to, isNew }: { field: Declaration; to: EnumEdit["to"]; isNew: boolean },
): EnumEdit {
  const at = declared(field);
  const pathOf = (one: Declaration) => `${sheet.path(one.node)}.${sheet.nameOf(one)}`;
  if (isNew) {
    const uses = sheet.sharedBy(field, "encode").uses.map(pathOf);
    return { kind: "enum", at, to, told: { uses, resets: [] } };
  }
  const name = sheet.settings(field).get("encode") ?? "";
  const from = { name, members: sheet.members(field.node, field.field) };
  const uses = sheet.withSameEnum(field).map(pathOf);
  const resets = sheet.resetsWith(field, from, to).map(pathOf);
  return { kind: "enum", at, from, to, told: { uses, resets } };
}
