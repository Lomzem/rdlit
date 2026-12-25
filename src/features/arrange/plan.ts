import { clashIn, layoutAfter, movesIn, type Moves, type Sheet } from "#features/compile";
import { addressText, parseName, parseNumber } from "#features/edit";
import { hexOf } from "#lib/hex.ts";

/** New places for registers. The numbers are offsets in their containers. */
export interface Plan {
  readonly offsets: ReadonlyMap<number, bigint>;
  /** The first register that has to leave its place, with its old and its new address. */
  readonly pushed:
    | { readonly node: number; readonly from: bigint; readonly to: bigint }
    | undefined;
  readonly count: number;
  /** How far all of the pushed ones move, or `undefined` if they move by different distances. */
  readonly distance: bigint | undefined;
  /** What follows one of these registers, because the text gives it no address. */
  readonly also: Moves;
}

/** The nodes in the other uses of the same text. A use has the same nodes in the same order. */
function inAllUses(sheet: Sheet, parent: number, nodes: readonly number[]) {
  const [first] = nodes;
  if (parent < 0 || first === undefined) return [nodes];
  const { uses } = sheet.sharedBy({ node: first, field: -1 }, "address");
  return uses.map((use) => nodes.map((node) => node + use.node - first));
}

function byParent(sheet: Sheet, nodes: readonly number[]) {
  return Map.groupBy(nodes, (node) => sheet.parent(node));
}

interface Range {
  readonly from: bigint;
  readonly to: bigint;
}

function bytesOf(sheet: Sheet, node: number) {
  return BigInt(Math.max(8, sheet.width(node)) / 8);
}

function rangeAt(sheet: Sheet, node: number, from: bigint): Range {
  return { from, to: from + sheet.extent(node) };
}

function overlaps(one: Range, other: Range) {
  return one.from < other.to && other.from < one.to;
}

export interface Deletion {
  /** What goes away: registers, or a container without any register left. */
  readonly nodes: readonly number[];
  readonly containers: readonly number[];
  /** How many assignments go with them. */
  readonly assignments: number;
  /** What moves into their place. */
  readonly also: Moves;
}

/**
 * A container cannot be empty, so it goes with its last register. Gives the name of one that has to
 * stay, because other registers have the same type, or `undefined` for the file.
 */
export function planDeletion(
  sheet: Sheet,
  registers: readonly number[],
): Deletion | { readonly last: string | undefined } {
  let nodes = new Set(registers);
  const open = [...new Set(registers.map((node) => sheet.parent(node)))];
  for (let parent = open.pop(); parent !== undefined; parent = open.pop()) {
    const members = sheet.membersOf(parent);
    if (members.some((node) => !nodes.has(node))) continue;
    if (parent < 0) return { last: undefined };
    if (sheet.kind(parent) === "mem") continue;
    const { type, uses } = sheet.sharedBy({ node: members[0] ?? -1, field: -1 }, "name");
    if (uses.length > 1) return { last: type };
    nodes = nodes.difference(new Set(members)).add(parent);
    open.push(sheet.parent(parent));
  }
  const all = [...nodes];
  const gone = new Set(
    [...byParent(sheet, all)].flatMap(([parent, own]) => inAllUses(sheet, parent, own).flat()),
  );
  return {
    also: movesIn(sheet, layoutAfter(sheet, { gone })),
    nodes: all,
    containers: all.filter((node) => !sheet.isRegister(node)),
    assignments: sheet.assignmentsTo(all.map((node) => ({ node, field: -1 }))),
  };
}

/** Ranges that do not overlap, in the order of their addresses. */
class Taken {
  readonly #ranges: Range[];

  constructor(ranges: readonly Range[]) {
    this.#ranges = ranges.toSorted((one, other) => (one.from < other.from ? -1 : 1));
  }

  #after(address: bigint) {
    let [low, high] = [0, this.#ranges.length];
    while (low < high) {
      const middle = (low + high) >>> 1;
      if ((this.#ranges[middle]?.from ?? 0n) < address) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  has(range: Range) {
    const last = this.#ranges[this.#after(range.to) - 1];
    return last !== undefined && overlaps(last, range);
  }

  add(range: Range) {
    this.#ranges.splice(this.#after(range.from), 0, range);
  }
}

/**
 * Moves registers by the same distance. A register at one of the new places goes up in steps to the
 * next free one, and pushes the ones there. Gives a short reason if that is not possible.
 */
export function planMove(sheet: Sheet, nodes: readonly number[], distance: bigint): Plan | string {
  const moved = new Set(nodes);
  const step = nodes.reduce((most, node) => {
    const bytes = bytesOf(sheet, node);
    return bytes > most ? bytes : most;
  }, 1n);
  const offsets = new Map<number, bigint>();
  let pushed: Plan["pushed"];
  const distances = new Set<bigint>();
  let count = 0;

  for (const parent of new Set(nodes.map((node) => sheet.parent(node)))) {
    const base = sheet.address(parent);
    const own = nodes.filter((node) => sheet.parent(node) === parent);
    for (const node of own) {
      const address = sheet.address(node) + distance;
      if (address % bytesOf(sheet, node) !== 0n) return `Align to ${bytesOf(sheet, node)} bytes`;
      if (address < base) return `Min ${addressText(base)}`;
      offsets.set(node, address - base);
    }
    const taken = new Taken(
      own.map((node) => rangeAt(sheet, node, sheet.address(node) + distance)),
    );
    /** They go away with the ones before them. */
    const behind = new Set(own.flatMap((node) => sheet.followersOf(node)));
    const others = sheet
      .membersOf(parent)
      .filter((node) => !moved.has(node) && !behind.has(node))
      .toSorted((one, other) => (sheet.address(one) < sheet.address(other) ? -1 : 1));
    for (const node of others) {
      const from = sheet.address(node);
      const range = rangeAt(sheet, node, from);
      if (!taken.has(range)) continue;
      if (!sheet.isRegister(node) || sheet.count(node) > 1 || bytesOf(sheet, node) > step) {
        return `In use by ${sheet.name(node)}`;
      }
      let to = from + step;
      while (taken.has(rangeAt(sheet, node, to))) to += step;
      taken.add(rangeAt(sheet, node, to));
      offsets.set(node, to - base);
      pushed ??= { node, from, to };
      distances.add(to - from);
      count += 1;
    }
  }
  const isTooHigh = [...offsets].some(
    ([node, offset]) =>
      rangeAt(sheet, node, sheet.address(sheet.parent(node)) + offset).to > 1n << 64n,
  );
  if (isTooHigh) return "Max 64 bits";
  const all = new Map(
    [...byParent(sheet, [...offsets.keys()])].flatMap(([parent, own]) =>
      inAllUses(sheet, parent, own).flatMap((use) =>
        use.map((node, index) => [node, offsets.get(own[index] ?? -1)] as const),
      ),
    ),
  );
  const layout = layoutAfter(sheet, { offsets: all });
  const followers = [...layout.offsets.keys()].filter((node) => !all.has(node));
  const [one, other] = clashIn(sheet, layout, followers) ?? [];
  if (one !== undefined && other !== undefined) {
    return `${sheet.name(one)} overlaps ${sheet.name(other)}`;
  }
  const [first, ...others] = distances;
  const distanceOfAll = others.length === 0 ? first : undefined;
  return { offsets, pushed, count, distance: distanceOfAll, also: movesIn(sheet, layout, all) };
}

const REGISTER_BYTES = 4n;

/**
 * The bytes of a node with those after its last element. Other tools count them too, so a new
 * register cannot be there.
 */
function wholeRange(sheet: Sheet, node: number): Range {
  const from = sheet.address(node);
  const { to } = rangeAt(sheet, node, from);
  const end = sheet.count(node) > 1 ? from + sheet.stride(node) * BigInt(sheet.count(node)) : to;
  return { from, to: end > to ? end : to };
}

function aligned(address: bigint) {
  return ((address + REGISTER_BYTES - 1n) / REGISTER_BYTES) * REGISTER_BYTES;
}

/** The address after a register, or after the ones that follow it without a gap. */
export function freeAddress(sheet: Sheet, after: number) {
  if (after < 0) return 0n;
  return sheet
    .membersOf(sheet.parent(after))
    .map((node) => wholeRange(sheet, node))
    .toSorted((one, other) => (one.from < other.from ? -1 : 1))
    .reduce(
      (from, range) =>
        overlaps(range, { from, to: from + REGISTER_BYTES }) ? aligned(range.to) : from,
      aligned(wholeRange(sheet, after).to),
    );
}

/** What a new register moves, because the containers around it get larger. */
export function movesFor(sheet: Sheet, after: number, address: bigint): Moves {
  if (after < 0) return { names: [], paths: [] };
  const from = address - sheet.address(sheet.parent(after));
  const { uses } = sheet.sharedBy({ node: after, field: -1 }, "address");
  const ends = new Map(uses.map(({ node }) => [sheet.parent(node), from + REGISTER_BYTES]));
  return movesIn(sheet, layoutAfter(sheet, { ends }));
}

export interface NewRegister {
  readonly name: string;
  readonly address: bigint;
}

/**
 * Reads a new register for the container of `after`, or finds the box with a wrong value. In an open
 * element of an array, the user sees all addresses with `shift`.
 */
export function parseRegister(
  sheet: Sheet,
  after: number,
  typed: { readonly name: string; readonly address: string; readonly shift: bigint },
): NewRegister | { readonly wrong: "name" | "address"; readonly error: string } {
  const parent = after < 0 ? -1 : sheet.parent(after);
  const members = sheet.membersOf(parent);
  const name = parseName(typed.name);
  if ("error" in name) return { wrong: "name", error: name.error };
  if (members.some((node) => sheet.name(node) === name.value)) {
    return { wrong: "name", error: "Name in use" };
  }
  const address = parseNumber(typed.address, "hex");
  if ("error" in address) return { wrong: "address", error: address.error };
  const error = placeError(sheet, { parent, members, shift: typed.shift }, address.value);
  if (error !== undefined) return { wrong: "address", error };
  return { name: name.value, address: address.value };
}

interface Container {
  readonly parent: number;
  readonly members: readonly number[];
  readonly shift: bigint;
}

function placeError(sheet: Sheet, { parent, members, shift }: Container, address: bigint) {
  const from = address - shift;
  const least = sheet.address(parent);
  if (address % 4n !== 0n) return "Align to 4 bytes";
  if (from < least) return `Min ${addressText(least + shift)}`;
  if (address + 4n > 1n << 64n) return "Max 64 bits";
  const owner = members.find((node) =>
    overlaps(rangeAt(sheet, node, sheet.address(node)), { from, to: from + 4n }),
  );
  return owner === undefined ? undefined : `In use by ${sheet.name(owner)}`;
}

/** The lowest bit that no field has, or `undefined`. */
export function freeBit(sheet: Sheet, node: number) {
  const fields = sheet.fields(node);
  const bits = Array.from({ length: sheet.width(node) }, (_, bit) => bit);
  return bits.find((bit) => fields.every(({ msb, lsb }) => bit < lsb || msb < bit));
}

/** A folder as the destination of a move. */
export interface Destination {
  readonly path: string;
  readonly from: bigint;
  /** The last byte. */
  readonly to: bigint;
  /** The first free bytes after its first register. Without an end, all that follow are free. */
  readonly free: { readonly from: bigint; readonly to: bigint | undefined };
  /** Some of its registers, in the order of the addresses. */
  readonly sample: readonly number[];
}

const MOST_SAMPLES = 7;

/** How far the last element of all arrays around a node is from the first. */
function reachAround(sheet: Sheet, node: number) {
  let reach = 0n;
  for (let around = sheet.parent(node); around >= 0; around = sheet.parent(around)) {
    reach += sheet.stride(around) * BigInt(sheet.count(around) - 1);
  }
  return reach;
}

/** The folders in the order of the map, without the one that has all chosen registers already. */
export function destinationsOf(sheet: Sheet, chosen: readonly number[]): readonly Destination[] {
  const folders = new Map<string, number[]>();
  for (let node = 0; node < sheet.size; node += 1) {
    if (!sheet.isRegister(node)) continue;
    const path = sheet.folder(node);
    const known = folders.get(path);
    if (known) known.push(node);
    else folders.set(path, [node]);
  }
  const [source, ...others] = new Set(chosen.map((node) => sheet.folder(node)));
  if (source !== undefined && others.length === 0) folders.delete(source);
  return [...folders].map(([path, members]) => destinationOf(sheet, path, members));
}

function destinationOf(sheet: Sheet, path: string, members: readonly number[]): Destination {
  const ranges = members
    .map((node) => ({ node, ...rangeAt(sheet, node, sheet.address(node)) }))
    .toSorted((one, other) => (one.from < other.from ? -1 : 1));
  const from = ranges[0]?.from ?? 0n;
  let free = from;
  let next: bigint | undefined;
  let to = from;
  for (const range of ranges) {
    if (next === undefined && range.from > free) next = range.from;
    if (next === undefined && range.to > free) free = range.to;
    const last = range.to + reachAround(sheet, range.node);
    if (last > to) to = last;
  }
  const count = Math.min(MOST_SAMPLES, ranges.length);
  const sample = Array.from(
    { length: count },
    (_, index) => ranges[Math.floor((index * ranges.length) / count)]?.node ?? 0,
  );
  return {
    path,
    from,
    to: to - 1n,
    free: { from: free, to: next === undefined ? undefined : next - 1n },
    sample,
  };
}

export function distanceText(distance: bigint) {
  return `+${hexOf(distance)}`;
}
