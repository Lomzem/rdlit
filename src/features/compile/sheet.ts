import {
  ACCESSES,
  digitsOf,
  KINDS,
  SEPARATOR,
  type Access,
  type Columns,
  type Kind,
} from "./columns.ts";

export interface EnumMember {
  readonly name: string;
  readonly value: bigint;
}

export interface Field {
  readonly name: string;
  readonly msb: number;
  readonly lsb: number;
  readonly access: Access;
  readonly software: string;
  readonly hardware: string;
  readonly reset: bigint | undefined;
}

/** A part of the compiled text. */
export interface Span {
  readonly from: number;
  readonly to: number;
}

/** A register or a container, and one of the fields of a register, or -1. */
export interface Declaration {
  readonly node: number;
  readonly field: number;
}

/** What changes together with a value, and the name of the type that holds it. */
export interface Shared {
  readonly type: string;
  readonly uses: readonly Declaration[];
}

/** They belong to an instance. The other values belong to its type. */
const OF_INSTANCE = new Set(["name", "address", "bits"]);

function placesOf(column: Uint32Array, place: number) {
  const start = column[place] ?? 0;
  const places: number[] = [];
  for (let at = column.indexOf(start); at >= 0; at = column.indexOf(start, at + 1)) {
    places.push(at);
  }
  return places;
}

/** The map of one valid text. A node is a number from 0 to `size`, in the order of the text. */
export class Sheet {
  readonly #columns: Columns;
  readonly size: number;
  readonly registers: number;

  constructor(columns: Columns) {
    this.#columns = columns;
    this.size = columns.kind.length;
    this.registers = columns.searchNode.length;
  }

  #string(place = 0) {
    const { strings, stringEnds } = this.#columns;
    return strings.slice(place === 0 ? 0 : stringEnds[place - 1], stringEnds[place]);
  }

  /** The columns of the search, which `find` reads as a whole. */
  get index() {
    const { search, searchNode, searchParts } = this.#columns;
    return { search, searchNode, searchParts };
  }

  kind(node: number): Kind {
    return KINDS[this.#columns.kind[node] ?? 0] ?? "reg";
  }

  isRegister(node: number) {
    return this.#columns.kind[node] === 0;
  }

  parent(node: number) {
    return this.#columns.parent[node] ?? -1;
  }

  end(node: number) {
    return this.#columns.end[node] ?? this.size;
  }

  isFlat(node: number) {
    return this.#columns.flat[node] === 1;
  }

  name(node: number) {
    return this.#string(this.#columns.nameId[node]);
  }

  dimensions(node: number) {
    return this.#string(this.#columns.dimensionsId[node]);
  }

  /** Equal numbers mean equal folders. */
  folderId(node: number) {
    return this.#columns.folderId[node] ?? 0;
  }

  folder(node: number) {
    return this.#string(this.folderId(node));
  }

  address(node: number) {
    return this.#columns.address[node] ?? 0n;
  }

  /** The nodes that start at an address. */
  atAddress(address: bigint): readonly number[] {
    const { address: addresses } = this.#columns;
    return [...addresses.keys()].filter((node) => addresses[node] === address);
  }

  /** The address inside the container. */
  offset(node: number) {
    return this.address(node) - this.address(this.parent(node));
  }

  /** The digits before the last four. Equal numbers mean equal digits. */
  page(node: number) {
    return this.address(node) >> 16n;
  }

  stride(node: number) {
    return this.#columns.stride[node] ?? 0n;
  }

  count(node: number) {
    return this.#columns.count[node] ?? 1;
  }

  width(node: number) {
    return this.#columns.width[node] ?? 32;
  }

  fieldCount(node: number) {
    const { fieldStart } = this.#columns;
    return (fieldStart[node + 1] ?? 0) - (fieldStart[node] ?? 0);
  }

  field(node: number, index: number): Field {
    const columns = this.#columns;
    const place = (columns.fieldStart[node] ?? 0) + index;
    const reset = this.#string(columns.resetId[place]);
    return {
      name: this.#string(columns.fieldNameId[place]),
      msb: columns.msb[place] ?? 0,
      lsb: columns.lsb[place] ?? 0,
      access: ACCESSES[columns.fieldAccess[place] ?? 0] ?? "readWrite",
      software: this.#string(columns.softwareId[place]),
      hardware: this.#string(columns.hardwareId[place]),
      reset: reset === "" ? undefined : BigInt(reset),
    };
  }

  fields(node: number): readonly Field[] {
    return Array.from({ length: this.fieldCount(node) }, (_, index) => this.field(node, index));
  }

  /** The properties that the text sets on a register, or on one of its fields. */
  settings({ node, field }: Declaration): ReadonlyMap<string, string> {
    const { nodeSettingsId, fieldSettingsId, fieldStart } = this.#columns;
    const text = this.#string(
      field < 0 ? nodeSettingsId[node] : fieldSettingsId[(fieldStart[node] ?? 0) + field],
    );
    const parts = text === "" ? [] : text.split(SEPARATOR);
    const settings = new Map<string, string>();
    for (let at = 0; at < parts.length; at += 2) settings.set(parts[at] ?? "", parts[at + 1] ?? "");
    return settings;
  }

  members(node: number, index: number): readonly EnumMember[] {
    const { fieldStart, enumeration, enumStart, memberNameId, memberValueId } = this.#columns;
    const place = enumeration[(fieldStart[node] ?? 0) + index] ?? 0;
    if (place === 0) return [];
    const [from = 0, to = 0] = [enumStart[place - 1], enumStart[place]];
    return Array.from({ length: to - from }, (_, member) => ({
      name: this.#string(memberNameId[from + member]),
      value: BigInt(this.#string(memberValueId[from + member])),
    }));
  }

  /** Where the text makes this register or container. */
  span(node: number): Span {
    const { nodeFrom, nodeTo } = this.#columns;
    return { from: nodeFrom[node] ?? 0, to: nodeTo[node] ?? 0 };
  }

  /** Where the text describes it. This is the same place if the type has no use elsewhere. */
  typeSpan(node: number): Span {
    const { typeFrom, typeTo } = this.#columns;
    return { from: typeFrom[node] ?? 0, to: typeTo[node] ?? 0 };
  }

  fieldSpan(node: number, index: number): Span {
    const { fieldStart, fieldFrom, fieldTo } = this.#columns;
    const place = (fieldStart[node] ?? 0) + index;
    return { from: fieldFrom[place] ?? 0, to: fieldTo[place] ?? 0 };
  }

  fieldTypeSpan(node: number, index: number): Span {
    const { fieldStart, fieldTypeFrom, fieldTypeTo } = this.#columns;
    const place = (fieldStart[node] ?? 0) + index;
    return { from: fieldTypeFrom[place] ?? 0, to: fieldTypeTo[place] ?? 0 };
  }

  /** All nodes that the same part of the text makes, for example in two uses of one container. */
  instancesOf(node: number): readonly number[] {
    return placesOf(this.#columns.nodeFrom, node);
  }

  #fieldAt(place: number): Declaration {
    const { fieldStart } = this.#columns;
    const node = countUpTo(fieldStart, place) - 1;
    return { node, field: place - (fieldStart[node] ?? 0) };
  }

  /** The closest type with a name around the text of a node, or around its fields. */
  #typeAround(node: number) {
    for (let around = node; around >= 0; around = this.parent(around)) {
      const name = this.#string(this.#columns.typeNameId[around]);
      if (name !== "") return name;
    }
    return "";
  }

  /** Where a field has this property if not in its type. */
  #ownPlace(place: number, property: string) {
    const names = this.#string(this.#columns.fieldOwnId[place]).split(SEPARATOR);
    return names.find((name) => name.split("@")[0] === property);
  }

  /** All that the declaration at a place of the compiled text makes. */
  usesAt(position: number): readonly Declaration[] {
    const found = this.declarationAt(position);
    return found ? this.usesOf(found) : [];
  }

  /** All that the same part of the text makes, for example in two uses of a type. */
  usesOf({ node, field }: Declaration): readonly Declaration[] {
    const { fieldStart, fieldFrom } = this.#columns;
    if (field < 0) return this.instancesOf(node).map((use) => ({ node: use, field }));
    const place = (fieldStart[node] ?? 0) + field;
    return placesOf(fieldFrom, place).map((use) => this.#fieldAt(use));
  }

  /** Whether the text assigns the property to this field from outside its type. */
  isOverridden({ node, field }: Declaration, property: string) {
    const place = (this.#columns.fieldStart[node] ?? 0) + field;
    return field >= 0 && (this.#ownPlace(place, property)?.includes("@") ?? false);
  }

  /** What else a change of this value changes. */
  sharedBy({ node, field }: Declaration, property: string): Shared {
    const { nodeFrom, typeFrom, typeNameId, fieldFrom, fieldTypeFrom } = this.#columns;
    if (field < 0) {
      const isOwn = OF_INSTANCE.has(property) || typeNameId[node] === 0;
      const uses = placesOf(isOwn ? nodeFrom : typeFrom, node);
      return {
        type: this.#typeAround(isOwn ? this.parent(node) : node),
        uses: uses.map((use) => ({ node: use, field: -1 })),
      };
    }
    const place = (this.#columns.fieldStart[node] ?? 0) + field;
    const own = this.#ownPlace(place, property);
    const typeName = this.#string(this.#columns.fieldTypeNameId[place]);
    if (OF_INSTANCE.has(property) || own !== undefined || typeName === "") {
      const uses = placesOf(fieldFrom, place).filter(
        (use) => OF_INSTANCE.has(property) || this.#ownPlace(use, property) === own,
      );
      return { type: this.#typeAround(node), uses: uses.map((use) => this.#fieldAt(use)) };
    }
    const uses = placesOf(fieldTypeFrom, place).filter(
      (use) => this.#ownPlace(use, property) === undefined,
    );
    return { type: typeName, uses: uses.map((use) => this.#fieldAt(use)) };
  }

  /** The smallest declaration around a place in the compiled text. */
  declarationAt(position: number): Declaration | undefined {
    const { spanFrom, spanTo, spanParent, spanNode, spanField, fieldStart } = this.#columns;
    let span = countUpTo(spanFrom, position) - 1;
    while (span >= 0 && (spanTo[span] ?? 0) < position) span = spanParent[span] ?? -1;
    const node = spanNode[span];
    if (node === undefined) return undefined;
    const place = spanField[span] ?? -1;
    return { node, field: place < 0 ? -1 : place - (fieldStart[node] ?? 0) };
  }
}

/** The number of values at the start of a sorted list that are at most `limit`. */
export function countUpTo(list: ArrayLike<number>, limit: number) {
  let [low, high] = [0, list.length];
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((list[middle] ?? 0) <= limit) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** `0x2021_0110` as the part before the last four digits and those four. */
export function addressParts(address: bigint): readonly [prefix: string, offset: string] {
  const digits = digitsOf(address);
  return [`0x${digits.slice(0, -4)}_`, digits.slice(-4)];
}
