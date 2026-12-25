import type { Bits, Declaration, Sheet } from "./sheet.ts";

/** What a place is a multiple of beside its unit: nothing, the size of an element, or that of all. */
export const FITS = ["unit", "size", "span"] as const;

/** How the library finds the place of a node whose text has none. */
export interface Rule {
  readonly unit: bigint;
  readonly fit: (typeof FITS)[number];
}

/** What an edit does to the nodes directly in containers. The offsets count from the container. */
export interface Placing {
  /** Without an offset, a node stands behind the one before it. */
  readonly offsets?: ReadonlyMap<number, bigint | undefined>;
  readonly gone?: ReadonlySet<number>;
  /** Where a new register ends in some containers. */
  readonly ends?: ReadonlyMap<number, bigint>;
}

/** Where nodes are after an edit. */
export interface Layout {
  /** The nodes that get another offset. */
  readonly offsets: ReadonlyMap<number, bigint>;
  /** The arrays whose elements get another distance. */
  readonly stretched: ReadonlySet<number>;
}

function roundedUp(size: bigint) {
  return size <= 1n ? 1n : 1n << BigInt((size - 1n).toString(2).length);
}

function largest(...values: readonly bigint[]) {
  return values.reduce((most, value) => (value > most ? value : most), 0n);
}

/** Places the nodes as the library does it: each without a place stands behind the one before it. */
class Allocator {
  readonly #sheet: Sheet;
  readonly #given: ReadonlyMap<number, bigint | undefined>;
  readonly #placing: Placing;
  /** The containers that got another size. */
  readonly #sizes = new Map<number, bigint>();
  readonly offsets = new Map<number, bigint>();
  readonly stretched = new Set<number>();

  constructor(sheet: Sheet, placing: Placing) {
    this.#sheet = sheet;
    this.#placing = placing;
    this.#given = placing.offsets ?? new Map();
  }

  /** The bytes of one element, and those of all. */
  #extentOf(node: number) {
    const sheet = this.#sheet;
    const known = this.#sizes.get(node);
    if (known === undefined) return { size: sheet.bytes(node), span: sheet.extent(node) };
    const stride = sheet.isStrided(node) ? sheet.stride(node) : known;
    return { size: known, span: stride * BigInt(sheet.count(node) - 1) + known };
  }

  #offsetOf(node: number, end: bigint) {
    const sheet = this.#sheet;
    const given = this.#given.get(node);
    if (given !== undefined) return given;
    if (sheet.isPlaced(node) && !this.#given.has(node)) return sheet.offset(node);
    const { unit, fit } = sheet.rule(node);
    const { size, span } = this.#extentOf(node);
    const own = fit === "unit" ? 1n : roundedUp(fit === "size" ? size : span);
    const step = largest(unit, own);
    return ((end + step - 1n) / step) * step;
  }

  /**
   * Places the nodes of a container. The size of the file does not matter, so there the work starts
   * at the first changed node, and ends at the next one with a place after the last.
   */
  place(container: number) {
    const sheet = this.#sheet;
    const isFile = container < 0;
    const members = sheet.membersOf(container);
    const { ends, gone } = this.#placing;
    const isChanged = (node: number) =>
      this.#given.has(node) || this.#sizes.has(node) || gone?.has(node) === true;
    const first = isFile ? Math.max(0, members.findIndex(isChanged)) : 0;
    const last = isFile ? members.findLastIndex(isChanged) : members.length;
    const before = members[first - 1];
    let end = before === undefined ? 0n : sheet.offset(before) + sheet.extent(before);
    let size = ends?.get(container) ?? 0n;
    for (const [index, node] of members.slice(first).entries()) {
      if (first + index > last && sheet.isPlaced(node)) break;
      if (gone?.has(node)) continue;
      const offset = this.#offsetOf(node, end);
      if (offset !== sheet.offset(node)) this.offsets.set(node, offset);
      end = offset + this.#extentOf(node).span;
      size = largest(size, end);
    }
    if (isFile || sheet.kind(container) === "mem" || size === sheet.bytes(container)) return false;
    this.#sizes.set(container, size);
    if (sheet.count(container) > 1 && !sheet.isStrided(container)) this.stretched.add(container);
    return true;
  }
}

/** The nodes that an edit moves, also in the containers around it. */
export function layoutAfter(sheet: Sheet, placing: Placing): Layout {
  const allocator = new Allocator(sheet, placing);
  const changed = [...(placing.offsets?.keys() ?? []), ...(placing.gone ?? [])];
  const around = changed.map((node) => sheet.parent(node));
  const open = new Set([...around, ...(placing.ends?.keys() ?? [])]);
  // A container has a larger number than what is around it, and has to be ready before it.
  while (open.size > 0) {
    const container = [...open].reduce((most, node) => Math.max(most, node), -1);
    open.delete(container);
    if (allocator.place(container)) open.add(sheet.parent(container));
  }
  return allocator;
}

/** The address of a node after an edit, with what moves the containers around it. */
export function addressIn(sheet: Sheet, { offsets }: Pick<Layout, "offsets">, node: number) {
  let address = 0n;
  for (let around = node; around >= 0; around = sheet.parent(around)) {
    address += offsets.get(around) ?? sheet.offset(around);
  }
  return address;
}

/**
 * The fields behind one that move if they start at this bit instead, each with its new bits. All of
 * them count from the lowest one.
 */
export function bitsAfter(
  sheet: Sheet,
  from: Declaration,
  start: number,
): ReadonlyMap<number, Bits> {
  const moved = new Map<number, Bits>();
  let next = start;
  for (const index of sheet.fieldsBehind(from)) {
    const old = sheet.field(from.node, index);
    if (old.lsb === next) break;
    const bits = { msb: next + old.msb - old.lsb, lsb: next };
    moved.set(index, bits);
    next = bits.msb + 1;
  }
  return moved;
}

/** What moves with an edit: for the user by name, and for the Worker by path. */
export interface Moves {
  readonly names: readonly string[];
  readonly paths: readonly string[];
}

/** The registers of a container without a row stand for it. */
function shownIn(sheet: Sheet, node: number): readonly number[] {
  return sheet.isFlat(node) ? sheet.membersOf(node).flatMap((one) => shownIn(sheet, one)) : [node];
}

/** What moves beside the nodes that the edit is for. */
export function movesIn(
  sheet: Sheet,
  { offsets, stretched }: Layout,
  own: Pick<ReadonlySet<number>, "has"> = new Set(),
): Moves {
  const others = [...new Set([...offsets.keys(), ...stretched])]
    .filter((node) => !own.has(node))
    .toSorted((one, other) => one - other);
  const names = others.flatMap((node) => shownIn(sheet, node)).map((node) => sheet.name(node));
  return { names: [...new Set(names)], paths: others.map((node) => sheet.path(node)) };
}

/** The same for the fields of some registers. */
export function fieldMovesIn(
  sheet: Sheet,
  fields: Iterable<number>,
  nodes: readonly number[],
): Moves {
  const [first = -1] = nodes;
  const names = [...fields].map((field) => sheet.nameOf({ node: first, field }));
  return {
    names,
    paths: nodes.flatMap((node) => names.map((name) => `${sheet.path(node)}.${name}`)),
  };
}

/** Some nodes, each with the one before it, as they stand in the text. */
function runsIn(sheet: Sheet, nodes: readonly number[]): readonly (readonly number[])[] {
  const runs: number[][] = [];
  for (const node of nodes) {
    const run = runs.at(-1);
    const before = run?.at(-1) ?? -1;
    const isNext = sheet.end(before) === node && sheet.parent(before) === sheet.parent(node);
    if (run && isNext) run.push(node);
    else runs.push([node]);
  }
  return runs;
}

/**
 * The first of these nodes that comes onto another one, and that one. Two that had bytes together
 * before can keep them. Nodes that stand one behind the other take one range, so a long row of them
 * needs one search.
 */
export function clashIn(
  sheet: Sheet,
  { offsets }: Pick<Layout, "offsets">,
  nodes: readonly number[],
): readonly [node: number, other: number] | undefined {
  const old = (node: number) => sheet.offset(node);
  const now = (node: number) => offsets.get(node) ?? sheet.offset(node);
  const meets = (one: number, other: number, at: (node: number) => bigint) =>
    at(one) < at(other) + sheet.extent(other) && at(other) < at(one) + sheet.extent(one);
  for (const run of runsIn(sheet, nodes)) {
    const [first = -1] = run;
    const own = new Set(run);
    const [from, to] = [now(first), largest(...run.map((node) => now(node) + sheet.extent(node)))];
    for (const other of sheet.membersOf(sheet.parent(first))) {
      const start = now(other);
      if (own.has(other) || start >= to || start + sheet.extent(other) <= from) continue;
      const node = run.find((one) => meets(one, other, now) && !meets(one, other, old));
      if (node !== undefined) return [node, other];
    }
  }
  return undefined;
}
