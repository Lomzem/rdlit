import type { Declaration, MapEdit, Sheet } from "#features/compile";
import { hexOf } from "#lib/hex.ts";
import { largest, parseName, parseNumber } from "./numbers.ts";

type EnumEdit = Extract<MapEdit, { kind: "enum" }>;
export type EnumContent = EnumEdit["to"];

/** A value of an enum as the user types it. */
export interface EnumRow {
  readonly name: string;
  readonly value: string;
  /** The name that it has in the text. A new one has none. */
  readonly was?: string;
}

/** The form for a new enum, or for the one that a field has. */
export interface EnumDraft {
  /** The enum in the text. */
  readonly from?: EnumContent;
  readonly name: string;
  readonly rows: readonly EnumRow[];
}

/** A box of the form: the name of the enum for row -1, or a part of one value. */
export interface EnumBox {
  readonly row: number;
  readonly key: "name" | "value";
}

interface Wrong extends EnumBox {
  readonly error: string;
  /** Only a new box is empty, so the form tells it when the user is done. */
  readonly isEmpty: boolean;
}

export interface EnumTrial {
  readonly wrong?: Wrong;
  readonly to?: EnumContent;
}

/** What the form writes, or the first box with a wrong value. */
export function enumTrial(
  { from, name, rows }: EnumDraft,
  { used, most }: { readonly used: readonly string[]; readonly most: bigint },
): EnumTrial {
  const names = new Set<string>();
  const values = new Set<bigint>();
  const wrong = (row: number, key: EnumBox["key"], error: string): EnumTrial => {
    const text = row < 0 ? name : rows[row]?.[key];
    return { wrong: { row, key, error, isEmpty: text === "" } };
  };

  const own = parseName(name);
  if ("error" in own) return wrong(-1, "name", own.error);
  if (own.value !== from?.name && used.includes(own.value)) return wrong(-1, "name", "Name in use");
  const members: EnumContent["members"][number][] = [];
  for (const [row, { name: typed, value: digits, was }] of rows.entries()) {
    const value = parseNumber(digits);
    if ("error" in value) return wrong(row, "value", value.error);
    if (value.value > most) return wrong(row, "value", `Max ${hexOf(most)}`);
    if (values.has(value.value)) return wrong(row, "value", "Value in use");
    const member = parseName(typed);
    if ("error" in member) return wrong(row, "name", member.error);
    if (names.has(member.value)) return wrong(row, "name", "Name in use");
    values.add(value.value);
    names.add(member.value);
    members.push({ name: member.value, value: value.value, ...(was !== undefined && { was }) });
  }
  return { to: { name: own.value, members } };
}

/** The next value, or the first free one. There is none if the field has no more. */
export function nextValue(rows: readonly EnumRow[], most: bigint) {
  const used = new Set(
    rows.flatMap(({ value }) => {
      const parsed = parseNumber(value);
      return "error" in parsed ? [] : [parsed.value];
    }),
  );
  let next = -1n;
  for (const value of used) if (value > next) next = value;
  if (next < most) return next + 1n;
  for (let value = 0n; value <= most; value += 1n) if (!used.has(value)) return value;
  return undefined;
}

/** The enum of a field in the form. */
export function draftOf(sheet: Sheet, declaration: Declaration): EnumDraft {
  const name = sheet.settings(declaration).get("encode") ?? "";
  const members = sheet.members(declaration.node, declaration.field);
  return {
    from: { name, members },
    name,
    rows: members.map((one) => ({ name: one.name, value: hexOf(one.value), was: one.name })),
  };
}

export function newDraft(sheet: Sheet, declaration: Declaration): EnumDraft {
  const field = sheet.nameOf(declaration).replace(/^\\/u, "");
  const used = new Set(sheet.enumNames);
  let name = `${field}_e`;
  for (let count = 2; used.has(name); count += 1) name = `${field}_${count}_e`;
  return { name, rows: ["0x0", "0x1"].map((value) => ({ name: "", value })) };
}

/** The most that each of these fields can have. */
export function mostIn(sheet: Sheet, fields: readonly Declaration[]) {
  const widths = fields.map(({ node, field }) => {
    const { msb, lsb } = sheet.field(node, field);
    return msb - lsb + 1;
  });
  return largest(Math.min(...widths));
}
