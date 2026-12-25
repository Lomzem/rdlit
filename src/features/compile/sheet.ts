import { ACCESSES, digitsOf, KINDS, type Access, type Columns, type Kind } from "./columns.ts";

export interface EnumMember {
  readonly name: string;
  readonly value: bigint;
}

export interface Field {
  readonly name: string;
  /** The numbers of its bits in the text, such as `7:0`, or `0:7` with `msb0`. */
  readonly bits: string;
  /** Both count from the least significant bit, whatever the text does. */
  readonly msb: number;
  readonly lsb: number;
  readonly access: Access;
  readonly software: string;
  readonly hardware: string;
  readonly reset: bigint | undefined;
  /** The signal or the field that gives the reset, or empty. */
  readonly resetSource: string;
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

function placesOf(column: Uint32Array, value: number) {
  const places: number[] = [];
  for (let at = column.indexOf(value); at >= 0; at = column.indexOf(value, at + 1)) places.push(at);
  return places;
}

/** The map of one valid text. A node is a number from 0 to `size`, in the order of the text. */
export class Sheet {
  readonly #columns: Columns;
  /** The addresses as pairs of numbers, low before high, because a list reads one for each row. */
  readonly #halves: Uint32Array;
  readonly size: number;
  readonly registers: number;
  /** Whether the text counts the bits of all registers from the most significant one. */
  readonly msb0: boolean;

  /** What else `systemrdl-compiler` does with the fields of some registers. */
  readonly #notes: ReadonlyMap<number, readonly string[]>;

  constructor(columns: Columns) {
    this.#columns = columns;
    const { buffer, byteOffset, length } = columns.address;
    this.#halves = new Uint32Array(buffer, byteOffset, length * 2);
    this.size = columns.kind.length;
    this.registers = columns.searchNode.length;
    this.msb0 = this.registers > 0 && columns.searchNode.every((node) => this.isMsb0(node));
    this.#notes = this.#placeNotes();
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

  /** The number of containers around a node that have a row. */
  depth(node: number) {
    let depth = 0;
    for (let around = this.parent(node); around >= 0; around = this.parent(around)) {
      if (!this.isFlat(around)) depth += 1;
    }
    return depth;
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

  /** The digits before the last four. Equal numbers mean equal digits. */
  page(node: number) {
    const [low, high] = [this.#halves[2 * node] ?? 0, this.#halves[2 * node + 1] ?? 0];
    return high * 0x10000 + (low >>> 16);
  }

  stride(node: number) {
    return this.#columns.stride[node] ?? 0n;
  }

  /** What `systemrdl-compiler` adds to the address. */
  addressShift(node: number) {
    return this.#columns.addressShift[node] ?? 0n;
  }

  strideShift(node: number) {
    return this.#columns.strideShift[node] ?? 0n;
  }

  /** What else `systemrdl-compiler` does with the fields of this register. */
  notes(node: number) {
    return this.#notes.get(node) ?? [];
  }

  #placeNotes() {
    const notes = new Map<number, readonly string[]>();
    for (const { at, name, rejects, fact } of this.#columns.notes) {
      const [found] = this.declarationsAt(at, 1);
      if (!found) continue;
      const { node, field, span } = found;
      const fieldName = field < 0 ? name : this.field(node, field).name;
      const text = rejects ? `rejects ${fieldName}: ${fact}` : `${fieldName} ${fact}`;
      const registers = this.isRegister(node)
        ? this.registersOf(span)
        : this.#firstWith(node, name);
      for (const register of registers) {
        notes.set(register, [...(notes.get(register) ?? []), text]);
      }
    }
    return notes;
  }

  /** The first register in a container that has this field. */
  #firstWith(container: number, field: string) {
    for (let node = container + 1; node < this.end(container); node += 1) {
      if (this.fields(node).some(({ name }) => name === field)) return [node];
    }
    return [];
  }

  /** The registers and containers that `systemrdl-compiler` can have in another way. */
  get different(): readonly number[] {
    const nodes = new Set([...this.#columns.shiftedNode, ...this.#notes.keys()]);
    return [...nodes].toSorted((a, b) => a - b);
  }

  count(node: number) {
    return this.#columns.count[node] ?? 1;
  }

  width(node: number) {
    return this.#columns.width[node] ?? 32;
  }

  isMsb0(node: number) {
    return this.#columns.msb0[node] === 1;
  }

  fieldCount(node: number) {
    const { fieldStart } = this.#columns;
    return (fieldStart[node + 1] ?? 0) - (fieldStart[node] ?? 0);
  }

  field(node: number, index: number): Field {
    const columns = this.#columns;
    const place = (columns.fieldStart[node] ?? 0) + index;
    const reset = this.#string(columns.resetId[place]);
    const [msb = 0, lsb = 0] = [columns.msb[place], columns.lsb[place]];
    const [first, last] = [msb, lsb].map((bit) =>
      this.isMsb0(node) ? this.width(node) - 1 - bit : bit,
    );
    return {
      name: this.#string(columns.fieldNameId[place]),
      bits: first === last ? `${first}` : `${first}:${last}`,
      msb,
      lsb,
      access: ACCESSES[columns.fieldAccess[place] ?? 0] ?? "readWrite",
      software: this.#string(columns.softwareId[place]),
      hardware: this.#string(columns.hardwareId[place]),
      reset: reset === "" ? undefined : BigInt(reset),
      resetSource: this.#string(columns.resetSourceId[place]),
    };
  }

  fields(node: number): readonly Field[] {
    return Array.from({ length: this.fieldCount(node) }, (_, index) => this.field(node, index));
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

  /** All nodes that the same part of the text makes, for example in two uses of one container. */
  instancesOf(node: number): readonly number[] {
    const { nodeFrom } = this.#columns;
    return placesOf(nodeFrom, nodeFrom[node] ?? 0);
  }

  /** All registers that a declaration makes or describes, for example all uses of a type. */
  registersOf({ from }: Span): readonly number[] {
    const { nodeFrom, typeFrom, fieldFrom, fieldTypeFrom, fieldStart } = this.#columns;
    const nodes = [nodeFrom, typeFrom].flatMap((column) => placesOf(column, from));
    const fields = [fieldFrom, fieldTypeFrom].flatMap((column) => placesOf(column, from));
    const around = fields.map((field) => countUpTo(fieldStart, field) - 1);
    return [...new Set([...nodes, ...around])].filter((node) => this.isRegister(node));
  }

  /**
   * The declarations around a place in the compiled text, from the smallest one outwards. Where two
   * touch, `side` tells whether the one before the place counts, or the one after it.
   */
  declarationsAt(
    position: number,
    side: -1 | 1,
  ): readonly (Declaration & { readonly span: Span })[] {
    const { spanFrom, spanTo, spanParent, spanNode, spanField, fieldStart } = this.#columns;
    const found: (Declaration & { readonly span: Span })[] = [];
    let at = countUpTo(spanFrom, side < 0 ? position - 1 : position) - 1;
    for (; at >= 0; at = spanParent[at] ?? -1) {
      const [span, node] = [{ from: spanFrom[at] ?? 0, to: spanTo[at] ?? 0 }, spanNode[at] ?? 0];
      const place = spanField[at] ?? -1;
      const field = place < 0 ? -1 : place - (fieldStart[node] ?? 0);
      if (position <= span.to) found.push({ node, field, span });
    }
    return found;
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
