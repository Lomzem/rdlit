import type { Analysis, FieldInstance, RegisterMap, SymbolReference } from "@lomzem/rdl";
import type { ResetMember } from "./edits.ts";
import { known } from "./instances.ts";
import type { Packed } from "./pack.ts";
import { countUpTo } from "./sheet.ts";

/** The names of a text. The library finds the references when something reads them. */
export type Names = Pick<Exclude<Analysis, { status: "failed" }>, "enums" | "references">;
type DeclaredEnum = Names["enums"][number];

export function hasResetMember(
  { map, fields }: Pick<Packed, "map" | "fields">,
  place: number,
  wanted: ResetMember,
) {
  const field = fields[place];
  if (!field || field.reset !== wanted.value) return false;
  const member = map.resetMember(field);
  return (
    member?.definition.start === wanted.definition.from &&
    member.definition.end === wanted.definition.to &&
    member.type === wanted.type &&
    member.name === wanted.name
  );
}

/** What the text says about the enums of one field. The fields are places in the columns. */
export interface EnumFacts {
  /** The enums that the field can name, in the order of the text, with the bits for each. */
  readonly choices: readonly { readonly name: string; readonly bits: number }[];
  readonly resetChoices: readonly ResetMember[];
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

interface Uses {
  readonly uses: number[];
  readonly resets: Map<string, number[]>;
}

/** A macro can put several definitions at the same place. Match by declaration, not spelling. */
function usesByField({ map, names, fields }: MapWithNames) {
  const references = inOrder(names.references);
  const definitions = [...new Set(references.map(({ definition }) => definition.start))].toSorted(
    (a, b) => a - b,
  );
  const owners = new Map<number, { declaration: DeclaredEnum; facts: Uses }[]>();
  const all: Uses[] = [];
  for (const one of names.enums) {
    const facts: Uses = { uses: [], resets: new Map() };
    all.push(facts);
    const { start, end } = one.source.range;
    for (let index = countUpTo(definitions, start - 1); index < definitions.length; index++) {
      const at = definitions[index];
      if (at === undefined || at >= end) break;
      const group = owners.get(at) ?? [];
      group.push({ declaration: one, facts });
      owners.set(at, group);
    }
  }
  function addUse(field: FieldInstance, place: number) {
    const encode = known(field, "encode");
    if (encode?.kind !== "enumType") return;
    for (const { definition } of namedIn(map, { field, property: "encode" }, references)) {
      for (const {
        declaration,
        facts: { uses },
      } of owners.get(definition.start) ?? []) {
        const matches =
          declaration.name === encode.name && declaration.nameRange.start === definition.start;
        if (matches && uses.at(-1) !== place) uses.push(place);
      }
    }
  }

  function addReset(field: FieldInstance, place: number) {
    if (field.reset === undefined) return;
    for (const { definition, name } of namedIn(map, { field, property: "reset" }, references)) {
      for (const {
        declaration,
        facts: { resets },
      } of owners.get(definition.start) ?? []) {
        if (declaration.nameRange.start === definition.start) continue;
        const places = resets.get(name) ?? [];
        if (places.at(-1) !== place) places.push(place);
        resets.set(name, places);
      }
    }
  }

  fields.forEach(addUse);
  fields.forEach(addReset);
  const byField: Uses[] = [];
  for (const facts of all) {
    for (const place of facts.uses) byField[place] ??= facts;
  }
  return byField;
}

function bitsFor(value: bigint) {
  return value === 0n ? 0 : value.toString(2).length;
}

/** The library resolves references lazily. Only an encoded field needs the index. */
export class EnumIndex {
  readonly #packed: MapWithNames;
  #byField: readonly Uses[] | undefined;

  constructor(packed: MapWithNames) {
    this.#packed = packed;
  }

  factsOf(place: number, needsUses = true): EnumFacts | undefined {
    const { map, fields } = this.#packed;
    const field = fields[place];
    if (!field) return undefined;
    const visible = (map.enumsFor(field) ?? []).toSorted(
      (one, other) => one.nameRange.start - other.nameRange.start,
    );
    const resetChoices = (map.enumsFor(field, "reset") ?? []).flatMap(
      ({ name: type, nameRange, definition: { members } }) => {
        const definition = { from: nameRange.start, to: nameRange.end };
        return members.map(({ name, value }) => ({ type, name, value, definition }));
      },
    );
    const choices = visible.map(({ name, definition: { members } }) => ({
      name,
      bits: Math.max(0, ...members.map(({ value }) => bitsFor(value))),
    }));
    if (needsUses && known(field, "encode")?.kind === "enumType") {
      const facts = (this.#byField ??= usesByField(this.#packed))[place];
      if (facts) return { choices, resetChoices, ...facts };
    }
    return { choices, resetChoices, uses: [], resets: new Map() };
  }
}

interface MapWithNames {
  readonly map: RegisterMap;
  readonly names: Names;
  /** By the places in the columns of the fields. */
  readonly fields: readonly FieldInstance[];
}
