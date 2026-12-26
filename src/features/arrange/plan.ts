import { Layout, movesIn, type ElementOf, type Moves, type Sheet } from "#features/compile";
import {
  distanceFor,
  endAround,
  parseName,
  parseNumber,
  placeFor,
  conflictIn,
  obstacleIn,
} from "#features/edit";
import { hexOf } from "#lib/hex.ts";
import { finish, type Steps } from "#lib/steps.ts";

/** The uses of one step. */
const USES = 32;

/** New places for registers. The numbers are offsets in their containers. */
export interface Plan {
  readonly offsets: ReadonlyMap<number, bigint>;
  /** The addresses that they give, in the first elements. */
  readonly addresses: ReadonlyMap<number, bigint>;
  /** The first register that has to leave its place, with its old and its new address on the page. */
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
 * stay, because other registers have the same type, or `undefined` for the file. A text is a reason
 * against the deletion.
 */
export function planDeletion(
  sheet: Sheet,
  registers: readonly number[],
): Deletion | { readonly last: string | undefined } | string {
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
  const layout = Layout.of(sheet, { gone });
  const obstacle = obstacleIn(sheet, layout) ?? finish(conflictIn(sheet, layout, gone));
  if (obstacle !== undefined) return obstacle;
  return {
    also: movesIn(sheet, layout),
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

/** The register with the lowest address, which the others follow in a move. */
export function firstOf(sheet: Sheet, nodes: readonly number[]) {
  return nodes.reduce(
    (low, node) => (low < 0 || sheet.address(node) < sheet.address(low) ? node : low),
    -1,
  );
}

/** Nodes with their new offsets, and the same in the other uses of their text. */
function inUses(sheet: Sheet, offsets: ReadonlyMap<number, bigint>) {
  return new Map(
    [...byParent(sheet, [...offsets.keys()])].flatMap(([parent, own]) =>
      inAllUses(sheet, parent, own).flatMap((use) =>
        use.map((node, index) => [node, offsets.get(own[index] ?? -1)] as const),
      ),
    ),
  );
}

/** Where a move goes: the address of the first register, as the user sees it. */
export interface Target {
  readonly address: bigint;
  readonly elementOf: ElementOf;
}

/**
 * Moves registers by the same distance. A register at one of the new places goes up in steps to the
 * next free one, and pushes the ones there. Gives a short reason if that is not possible.
 */
export function* planMove(
  sheet: Sheet,
  nodes: readonly number[],
  target: Target,
): Steps<Plan | string> {
  const first = firstOf(sheet, nodes);
  const { elementOf } = target;
  const distance = yield* distanceFor(sheet, [first, ...nodes], target, {
    layoutWith: (by) =>
      Layout.steps(sheet, { offsets: inUses(sheet, offsetsAt(sheet, nodes, by)) }, first),
    *refusalAt(by, address) {
      const plan = yield* planBy(sheet, nodes, by, { address, elementOf });
      return typeof plan === "string" ? plan : undefined;
    },
  });
  if (typeof distance === "string") return distance;
  return yield* planBy(sheet, nodes, distance, target);
}

function offsetsAt(sheet: Sheet, nodes: readonly number[], distance: bigint) {
  return new Map(nodes.map((node) => [node, sheet.offset(node) + distance]));
}

function* planBy(
  sheet: Sheet,
  nodes: readonly number[],
  distance: bigint,
  { address, elementOf }: Target,
): Steps<Plan | string> {
  const first = firstOf(sheet, nodes);
  const moved = new Set(nodes);
  const stepOf = (node: number) => sheet.registerStep(sheet.parent(node), sheet.width(node));
  const odd = nodes.find((node) => (sheet.offset(node) + distance) % stepOf(node) !== 0n);
  if (odd !== undefined) return `Align to ${stepOf(odd)} bytes`;
  const step = nodes.reduce((most, node) => {
    const own = stepOf(node);
    return own > most ? own : most;
  }, 1n);
  const offsets = offsetsAt(sheet, nodes, distance);
  const pushed: Pushed[] = [];

  for (const parent of new Set(nodes.map((node) => sheet.parent(node)))) {
    const own = nodes.filter((node) => sheet.parent(node) === parent);
    const taken = new Taken(own.map((node) => rangeAt(sheet, node, sheet.offset(node) + distance)));
    /** They go away with the ones before them. */
    const behind = new Set(own.flatMap((node) => sheet.followersOf(node)));
    const others = sheet
      .membersOf(parent)
      .filter((node) => !moved.has(node) && !behind.has(node))
      .toSorted((one, other) => (sheet.address(one) < sheet.address(other) ? -1 : 1));
    for (const node of others) {
      const from = sheet.offset(node);
      if (!taken.has(rangeAt(sheet, node, from))) continue;
      if (!sheet.isRegister(node) || sheet.count(node) > 1 || stepOf(node) > step) {
        return `In use by ${sheet.name(node)}`;
      }
      let to = from + step;
      while (taken.has(rangeAt(sheet, node, to))) to += step;
      taken.add(rangeAt(sheet, node, to));
      offsets.set(node, to);
      pushed.push({ node, distance: to - from });
    }
  }
  const all = inUses(sheet, offsets);
  const layout = yield* Layout.steps(sheet, { offsets: all });
  const obstacle = obstacleIn(sheet, layout);
  if (obstacle !== undefined) return obstacle;
  const isTooHigh = [...offsets.keys()].some(
    (node) => layout.address(node, elementOf) + sheet.extent(node) > 1n << 64n,
  );
  if (isTooHigh) return "Max 64 bits";
  const conflict = yield* conflictIn(sheet, layout, all.keys());
  if (conflict !== undefined) return conflict;
  const also = movesIn(sheet, layout, all);
  const [next] = pushed;
  const addresses = new Map([...offsets.keys()].map((node) => [node, layout.address(node)]));
  if (!next) return { offsets, addresses, pushed: undefined, count: 0, distance: undefined, also };
  // What a register pushes can make the containers around it larger, and move it with them.
  if (layout.address(first, elementOf) !== address) return `In use by ${sheet.name(next.node)}`;
  const { node } = next;
  const [from, to] = [sheet.addressIn(node, elementOf), layout.address(node, elementOf)];
  const isSame = pushed.every((one) => one.distance === to - from);
  return {
    offsets,
    addresses,
    pushed: { node, from, to },
    count: pushed.length,
    distance: isSame ? to - from : undefined,
    also,
  };
}

interface Pushed {
  readonly node: number;
  /** How far it moves inside its container. */
  readonly distance: bigint;
}

/**
 * The bytes of a node with those after its last element. Other tools count them too, so a new
 * register cannot be there.
 */
function wholeRange(sheet: Sheet, node: number): Range {
  const from = sheet.offset(node);
  const { to } = rangeAt(sheet, node, from);
  const end = sheet.count(node) > 1 ? from + sheet.stride(node) * BigInt(sheet.count(node)) : to;
  return { from, to: end > to ? end : to };
}

/**
 * The nodes around a new register, and those that have another place in another use of the same
 * text, for example because of a parameter.
 */
function* neighborsOf(sheet: Sheet, after: number): Steps<readonly number[]> {
  const parent = after < 0 ? -1 : sheet.parent(after);
  const own = sheet.membersOf(parent);
  const isElsewhere = (node: number, index: number) => {
    const twin = own[index] ?? -1;
    if (twin < 0) return true;
    return sheet.offset(node) !== sheet.offset(twin) || sheet.extent(node) !== sheet.extent(twin);
  };
  const all = [...own];
  const uses = inAllUses(sheet, parent, [after]).flat();
  for (const [count, node] of uses.entries()) {
    if (count % USES === USES - 1) yield;
    if (node !== after) all.push(...sheet.membersOf(sheet.parent(node)).filter(isElsewhere));
  }
  return all;
}

/** What the container of a new register asks of it. */
interface Room {
  /** The container, or -1 for the file. */
  readonly parent: number;
  readonly width: number;
  readonly bytes: bigint;
  readonly step: bigint;
  /** Where it ends, if it cannot grow. */
  readonly end: bigint | undefined;
}

function roomAt(sheet: Sheet, after: number): Room {
  const parent = after < 0 ? -1 : sheet.parent(after);
  const { width } = sheet.newRegister(parent);
  const isFixed = parent >= 0 && sheet.kind(parent) === "mem";
  return {
    parent,
    width,
    bytes: BigInt(width / 8),
    step: sheet.registerStep(parent, width),
    end: isFixed ? sheet.bytes(parent) : undefined,
  };
}

/** What a new register stands behind: a node, or the last one of the file for -1. */
export function placeAfter(sheet: Sheet, node: number) {
  const lastIn = (parent: number) => sheet.membersOf(parent).at(-1) ?? -1;
  const place = node < 0 ? lastIn(-1) : node;
  return sheet.isBridge && sheet.parent(place) < 0 ? lastIn(place) : place;
}

/**
 * The offset after a register, or after the ones that follow it without a gap, if there is room. Or
 * the first one from the start of its container.
 */
export function freeOffset(sheet: Sheet, after: number, isFromStart = false) {
  if (after < 0) return 0n;
  const { bytes, step, end } = roomAt(sheet, after);
  const aligned = (offset: bigint) => ((offset + step - 1n) / step) * step;
  const free = finish(neighborsOf(sheet, after))
    .map((node) => wholeRange(sheet, node))
    .toSorted((one, other) => (one.from < other.from ? -1 : 1))
    .reduce(
      (from, range) => (overlaps(range, { from, to: from + bytes }) ? aligned(range.to) : from),
      isFromStart ? 0n : aligned(wholeRange(sheet, after).to),
    );
  return end !== undefined && free + bytes > end ? undefined : free;
}

/** The map with a new register at an offset in the container of `after`. */
function* layoutWith(sheet: Sheet, after: number, offset: bigint, only?: number): Steps<Layout> {
  const { parent, bytes } = roomAt(sheet, after);
  if (parent < 0) return Layout.of(sheet, {});
  const { uses } = sheet.sharedBy({ node: after, field: -1 }, "address");
  const ends = new Map(uses.map(({ node }) => [sheet.parent(node), offset + bytes]));
  return yield* Layout.steps(sheet, { ends }, only);
}

/** The map with a new register, and its address as the user sees it there. */
function* landingAt(
  sheet: Sheet,
  after: number,
  offset: bigint,
  elementOf: ElementOf,
): Steps<{ readonly layout: Layout; readonly address: bigint }> {
  const layout = yield* layoutWith(sheet, after, offset, after);
  const parent = after < 0 ? -1 : sheet.parent(after);
  return { layout, address: layout.start(parent, elementOf) + offset };
}

/** The first address for a new register, or a short reason if there is none. */
export function firstAddress(sheet: Sheet, after: number, elementOf: ElementOf): bigint | string {
  for (const isFromStart of [false, true]) {
    const offset = freeOffset(sheet, after, isFromStart);
    if (offset === undefined) continue;
    const { address } = finish(landingAt(sheet, after, offset, elementOf));
    const layout = finish(layoutWith(sheet, after, offset));
    const obstacle = obstacleIn(sheet, layout);
    if (obstacle !== undefined) return obstacle;
    // A larger container can come onto what stands behind it.
    if (finish(conflictIn(sheet, layout, [])) === undefined) return address;
  }
  return `Full · ${sheet.name(sheet.parent(after))}`;
}

export interface NewRegister {
  readonly name: string;
  readonly offset: bigint;
  /** Its address in the first elements. */
  readonly address: bigint;
  /** Its bits, if the text has to say them. */
  readonly width: number | undefined;
  /** What it moves, because the containers around it get larger. */
  readonly also: Moves;
}

export type ReadRegister =
  | NewRegister
  | { readonly wrong: "name" | "address"; readonly error: string };

/** Reads a new register for the container of `after`, or finds the box with a wrong value. */
export function* parseRegister(
  sheet: Sheet,
  after: number,
  typed: { readonly name: string; readonly address: string; readonly elementOf: ElementOf },
): Steps<ReadRegister> {
  const parent = after < 0 ? -1 : sheet.parent(after);
  const name = parseName(typed.name);
  if ("error" in name) return { wrong: "name", error: name.error };
  if (sheet.membersOf(parent).some((node) => sheet.name(node) === name.value)) {
    return { wrong: "name", error: "Name in use" };
  }
  const address = parseNumber(typed.address, "hex");
  if ("error" in address) return { wrong: "address", error: address.error };
  const target = { address: address.value, elementOf: typed.elementOf };
  const offset = yield* offsetFor(sheet, after, target);
  if (typeof offset === "string") return { wrong: "address", error: offset };
  const layout = yield* layoutWith(sheet, after, offset);
  const { width, isWritten } = sheet.newRegister(parent);
  return {
    name: name.value,
    offset,
    address: layout.start(parent) + offset,
    width: isWritten ? width : undefined,
    also: movesIn(sheet, layout),
  };
}

/** The offset for a new register with a typed address, or what is wrong with it. */
function* offsetFor(
  sheet: Sheet,
  after: number,
  { address, elementOf }: Target,
): Steps<bigint | string> {
  const { parent, bytes, step } = roomAt(sheet, after);
  const direct = address - Layout.of(sheet, {}).start(parent, elementOf);
  const search = { address, direct, least: 0n, step, last: endAround(sheet, parent) };
  const neighbors = yield* neighborsOf(sheet, after);
  function* refusalAt(offset: bigint, start: bigint): Steps<string | undefined> {
    if (start + bytes > 1n << 64n) return "Max 64 bits";
    const range = { from: offset, to: offset + bytes };
    const owner = neighbors.find((node) =>
      overlaps(rangeAt(sheet, node, sheet.offset(node)), range),
    );
    if (owner !== undefined) return `In use by ${sheet.name(owner)}`;
    const layout = yield* layoutWith(sheet, after, offset);
    return obstacleIn(sheet, layout) ?? (yield* conflictIn(sheet, layout, []));
  }
  const offset = yield* placeFor(sheet, search, {
    landingAt: (place) => landingAt(sheet, after, place, elementOf),
    refusalAt,
  });
  if (typeof offset === "string") return offset;
  return (yield* refusalAt(offset, address)) ?? offset;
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
