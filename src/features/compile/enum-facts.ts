import type { Analysis, FieldInstance, RegisterMap, SymbolReference } from "@lomzem/rdl";
import { known } from "./instances.ts";

/** The names of a text. The library finds the references when something reads them. */
export type Names = Pick<Exclude<Analysis, { status: "failed" }>, "enums" | "references">;
type DeclaredEnum = Names["enums"][number];

/** What the text says about the enums of one field. The fields are places in the columns. */
export interface EnumFacts {
  /** The enums that the field can name, in the order of the text, with the bits for each. */
  readonly choices: readonly { readonly name: string; readonly bits: number }[];
  /** The fields that have the same enum. */
  readonly uses: readonly number[];
  /** The fields whose reset is one of its values, by the names of the values. */
  readonly resets: ReadonlyMap<string, readonly number[]>;
}

/** What the text names where it sets a property. A macro stands right behind that place. */
function namedIn(
  map: RegisterMap,
  { field, property }: { readonly field: FieldInstance; readonly property: string },
  references: readonly SymbolReference[],
) {
  const range = map.propertySource(field, property)?.range;
  if (!range) return [];
  let [low, high] = [0, references.length];
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((references[middle]?.range.start ?? 0) < range.start) low = middle + 1;
    else high = middle;
  }
  let end = low;
  while ((references[end]?.range.start ?? Infinity) <= range.end) end += 1;
  return references.slice(low, end);
}

function inOrder(references: readonly SymbolReference[]) {
  return references.toSorted((one, other) => one.range.start - other.range.start);
}

/** The enum that a field has. */
export function enumOf(
  map: RegisterMap,
  { enums, references }: Names,
  field: FieldInstance,
): DeclaredEnum | undefined {
  const encode = known(field, "encode");
  if (encode?.kind !== "enumType") return undefined;
  const named = namedIn(map, { field, property: "encode" }, inOrder(references));
  const starts = new Set(named.map(({ definition }) => definition.start));
  return enums.find(({ name, nameRange }) => name === encode.name && starts.has(nameRange.start));
}

/** The fields with this enum, and those with a reset from it. */
function usesOf(
  map: RegisterMap,
  { name, nameRange, source: { range } }: DeclaredEnum,
  {
    fields,
    references,
  }: { readonly fields: readonly FieldInstance[]; readonly references: Names["references"] },
): Pick<EnumFacts, "uses" | "resets"> {
  const own = inOrder(
    references.filter(({ definition: { start } }) => range.start <= start && start < range.end),
  );
  const isEnum = ({ definition }: SymbolReference) => definition.start === nameRange.start;
  const uses: number[] = [];
  const resets = new Map<string, number[]>();
  for (const [place, field] of fields.entries()) {
    const encode = known(field, "encode");
    const has = encode?.kind === "enumType" && encode.name === name;
    if (has && namedIn(map, { field, property: "encode" }, own).some(isEnum)) uses.push(place);
    if (field.reset === undefined) continue;
    for (const one of namedIn(map, { field, property: "reset" }, own)) {
      if (!isEnum(one)) resets.set(one.name, [...(resets.get(one.name) ?? []), place]);
    }
  }
  return { uses, resets };
}

function bitsFor(value: bigint) {
  return value === 0n ? 0 : value.toString(2).length;
}

/** The first facts of a map take about as long as its analysis, so only a user who asks waits. */
export function enumFactsOf(
  { map, names, fields }: MapWithNames,
  place: number,
): EnumFacts | undefined {
  const field = fields[place];
  if (!field) return undefined;
  if (names.enums.length === 0) return { choices: [], uses: [], resets: new Map() };
  const choices = (map.enumsFor(field) ?? [])
    .toSorted((one, other) => one.nameRange.start - other.nameRange.start)
    .map(({ name, definition: { members } }) => ({
      name,
      bits: Math.max(0, ...members.map(({ value }) => bitsFor(value))),
    }));
  const own = enumOf(map, names, field);
  const { references } = names;
  const facts = own ? usesOf(map, own, { fields, references }) : { uses: [], resets: new Map() };
  return { choices, ...facts };
}

interface MapWithNames {
  readonly map: RegisterMap;
  readonly names: Names;
  /** By the places in the columns of the fields. */
  readonly fields: readonly FieldInstance[];
}
