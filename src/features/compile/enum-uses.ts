import type {
  EnumDefinition,
  FieldInstance,
  Instance,
  RegisterMap,
  SymbolReference,
} from "@lomzem/rdl";
import type { DeclaredEnum } from "./enum-scope.ts";
import { known } from "./instances.ts";

/** What the fields take from one enum. The fields are places in the columns. */
export interface EnumUses {
  /** Where the text has the name of the enum. */
  readonly nameFrom: number;
  /** The fields that have it. */
  readonly fields: readonly number[];
  /** The fields whose reset is one of its values, by the names of the values. */
  readonly resets: ReadonlyMap<string, readonly number[]>;
}

interface Named {
  /** Where a part of the text names the enum or one of its values. */
  readonly at: number;
  readonly nameFrom: number;
  /** The name of the value, or nothing for the enum. */
  readonly member: string | undefined;
}

/** The places that name an enum, in the order of the text. */
export class EnumNames {
  readonly #named: readonly Named[];

  constructor(references: readonly SymbolReference[], enums: readonly DeclaredEnum[]) {
    const enumAt = (place: number) => {
      const one = enums.findLast(({ nameFrom }) => nameFrom <= place);
      return one && place < one.to ? one : undefined;
    };
    /** Many places name the same few definitions. */
    const found = new Map<number, DeclaredEnum | undefined>();
    const all = enums.length === 0 ? [] : references;
    this.#named = all
      .flatMap(({ name, range, definition: { start } }) => {
        const one = found.has(start) ? found.get(start) : enumAt(start);
        found.set(start, one);
        if (!one) return [];
        const { nameFrom } = one;
        return [{ at: range.start, nameFrom, member: start === nameFrom ? undefined : name }];
      })
      .toSorted((one, other) => one.at - other.at);
  }

  /** What the text names where it sets a property. A macro stands right behind that place. */
  in(map: RegisterMap, field: FieldInstance, property: string): readonly Named[] {
    const range = map.propertySource(field, property)?.range;
    if (!range || this.#named.length === 0) return [];
    let [low, high] = [0, this.#named.length];
    while (low < high) {
      const middle = (low + high) >>> 1;
      if ((this.#named[middle]?.at ?? 0) < range.start) low = middle + 1;
      else high = middle;
    }
    const found: Named[] = [];
    for (let next = this.#named[low]; next && next.at <= range.end; next = this.#named[low]) {
      found.push(next);
      low += 1;
    }
    return found;
  }

  /** Where the text has the name of the enum that a field has. */
  ofField(map: RegisterMap, field: FieldInstance) {
    const encode = known(field, "encode");
    if (encode?.kind !== "enumType") return undefined;
    return this.in(map, field, "encode").find(({ member }) => member === undefined)?.nameFrom;
  }
}

function added<Key>(lists: Map<Key, number[]>, key: Key, value: number) {
  const list = lists.get(key);
  if (list) list.push(value);
  else lists.set(key, [value]);
}

export function enumUsesOf(
  map: RegisterMap,
  names: EnumNames,
  fields: readonly FieldInstance[],
): readonly EnumUses[] {
  const having = new Map<number, number[]>();
  const resets = new Map<number, Map<string, number[]>>();
  for (const [place, field] of fields.entries()) {
    const own = names.ofField(map, field);
    if (own !== undefined) added(having, own, place);
    if (field.reset === undefined) continue;
    for (const { nameFrom, member } of names.in(map, field, "reset")) {
      if (member === undefined) continue;
      const lists = resets.get(nameFrom) ?? new Map<string, number[]>();
      added(lists, member, place);
      resets.set(nameFrom, lists);
    }
  }
  const all = new Set([...having.keys(), ...resets.keys()]);
  return [...all].map((nameFrom) => ({
    nameFrom,
    fields: having.get(nameFrom) ?? [],
    resets: resets.get(nameFrom) ?? new Map(),
  }));
}

export interface SizedEnum extends DeclaredEnum {
  /** The bits for its largest value, or 0 if no type that the map uses can name the enum. */
  readonly bits: number;
}

function bitsOf({ members }: EnumDefinition) {
  return Math.max(0, ...members.map(({ value }) => (value === 0n ? 0 : value.toString(2).length)));
}

/** An enum of a type itself has a longer scope than one inside. */
function outermost(enums: readonly DeclaredEnum[]) {
  return enums.toSorted((one, other) => other.scopeTo - one.scopeTo)[0];
}

/** An instance has the enums that its type defines, and the root also those outside all types. */
export function sizedEnums(
  map: RegisterMap,
  enums: readonly DeclaredEnum[],
  instances: readonly Instance[],
): readonly SizedEnum[] {
  const bits = new Map<number, number>();
  if (enums.length === 0) return [];
  const named = Map.groupBy(enums, ({ name }) => name);
  const types = new Set<number>();
  for (const instance of [...map.roots, ...instances]) {
    const range = map.definition(instance)?.range;
    // The uses of a type have the same enums.
    const type = range?.start ?? -1;
    if (types.has(type)) continue;
    types.add(type);
    for (const definition of Object.values(instance.enums)) {
      const same = named.get(definition.name) ?? [];
      const inside = same.filter(({ from, to }) => range && range.start <= from && to <= range.end);
      const own = outermost(inside) ?? (map.roots.includes(instance) ? outermost(same) : undefined);
      if (own && !bits.has(own.nameFrom)) bits.set(own.nameFrom, bitsOf(definition));
    }
  }
  return enums.map((one) => ({ ...one, bits: bits.get(one.nameFrom) ?? 0 }));
}
