import type { Declaration, Declared, FieldEnums, MapEdit, Sheet } from "#features/compile";

type EnumEdit = Extract<MapEdit, { kind: "enum" }>;

/** A new enum for a field, or with `enums` a change of the one that it has. */
export function enumEdit(
  sheet: Sheet,
  declared: (declaration: Declaration) => Declared,
  { field, to, enums }: { field: Declaration; to: EnumEdit["to"]; enums: FieldEnums | undefined },
): EnumEdit {
  const at = declared(field);
  const pathOf = (one: Declaration) => `${sheet.path(one.node)}.${sheet.nameOf(one)}`;
  if (!enums) {
    const uses = sheet.sharedBy(field, "encode").uses.map(pathOf);
    return { kind: "enum", at, to, told: { uses, resets: [] } };
  }
  const name = sheet.settings(field).get("encode") ?? "";
  const from = { name, members: sheet.members(field.node, field.field) };
  const uses = enums.uses.map(pathOf);
  const resets = enums.resetsWith(from, to).map(pathOf);
  return { kind: "enum", at, from, to, told: { uses, resets } };
}
