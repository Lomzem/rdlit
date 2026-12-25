import type { Bits, Declaration, Sheet } from "./sheet.ts";
import { othersIn, type Part } from "./strings.ts";

/** What a place is a multiple of beside its unit: nothing, the size of an element, or that of all. */
export const FITS = ["unit", "size", "span"] as const;

/** How the library finds the place of a node whose text has none. */
export interface Rule {
  readonly unit: bigint;
  readonly fit: (typeof FITS)[number];
}

/** The bytes of one element, and those from the first to the end of the last. */
interface Extent {
  readonly size: bigint;
  readonly span: bigint;
}

function largest(...values: readonly bigint[]) {
  return values.reduce((most, value) => (value > most ? value : most), 0n);
}

function roundedUp(size: bigint) {
  return size <= 1n ? 1n : 1n << BigInt((size - 1n).toString(2).length);
}

/** What the offset of a node is a multiple of if its text has none. */
export function stepOf({ unit, fit }: Rule, { size, span }: Extent) {
  return largest(unit, fit === "unit" ? 1n : roundedUp(fit === "size" ? size : span));
}

/** The level of a node whose text has a place. */
export const PLACED = 255;
/** The level of a step that is no power of two. */
const ODD = 254;

/** The exponent of a step. A node keeps to its step if it moves by a distance of at least its level. */
export function levelOf(step: bigint) {
  return (step & (step - 1n)) === 0n ? step.toString(2).length - 1 : ODD;
}

/** What an edit does to the nodes directly in containers. The offsets count from the container. */
export interface Placing {
  /** Without an offset, a node stands behind the one before it. */
  readonly offsets?: ReadonlyMap<number, bigint | undefined>;
  readonly gone?: ReadonlySet<number>;
  /** Where a new register ends in some containers. */
  readonly ends?: ReadonlyMap<number, bigint>;
}

/** Nodes of one container, one behind the other in the text, that move by the same distance. */
export interface Run {
  readonly first: number;
  readonly last: number;
  readonly count: number;
  readonly distance: bigint;
}

function added(sets: Map<number, Set<number>>, key: number, value: number) {
  const known = sets.get(key);
  if (known) known.add(value);
  else sets.set(key, new Set([value]));
}

function inOrder(numbers: Iterable<number>) {
  return [...numbers].toSorted((one, other) => one - other);
}

/** The bytes of a run after an edit. */
interface Range {
  readonly run: Run;
  readonly from: bigint;
  readonly to: bigint;
  /** Whether no other run gets some of them. */
  readonly isAlone: boolean;
}

/** The place of the last range that starts before an end, or -1. */
function lastBefore(ranges: readonly Range[], end: bigint) {
  let [low, high] = [0, ranges.length];
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((ranges[middle]?.from ?? 0n) < end) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

/**
 * Where nodes are after an edit, by the rules of the library. The steps of nearly all nodes are
 * powers of two, so also a long row of nodes moves in few runs.
 */
export class Layout {
  readonly #sheet: Sheet;
  readonly #placing: Placing;
  /** The nodes in each container that get another place or another size. */
  readonly #changed = new Map<number, Set<number>>();
  /** The containers with another size. */
  readonly #sizes = new Map<number, bigint>();
  /** What moves in each container, in the order of the text. */
  readonly #runs = new Map<number, Run[]>();
  /** The arrays whose elements get another distance. */
  readonly stretched = new Set<number>();

  constructor(sheet: Sheet, placing: Placing) {
    this.#sheet = sheet;
    this.#placing = placing;
    /** The containers to place, by their depth, because the inner ones have to be ready first. */
    const open = new Map<number, Set<number>>();
    for (const node of [...(placing.offsets?.keys() ?? []), ...(placing.gone ?? [])]) {
      added(this.#changed, sheet.parent(node), node);
    }
    for (const container of [...this.#changed.keys(), ...(placing.ends?.keys() ?? [])]) {
      added(open, this.#depth(container), container);
    }
    for (let depth = Math.max(0, ...open.keys()); depth >= 0; depth -= 1) {
      for (const container of open.get(depth) ?? []) {
        if (!this.#place(container)) continue;
        added(this.#changed, sheet.parent(container), container);
        added(open, depth - 1, sheet.parent(container));
      }
    }
  }

  #depth(container: number) {
    let depth = 0;
    for (let node = container; node >= 0; node = this.#sheet.parent(node)) depth += 1;
    return depth;
  }

  #extentOf(node: number): Extent {
    const sheet = this.#sheet;
    const size = this.#sizes.get(node);
    if (size === undefined) return { size: sheet.bytes(node), span: sheet.extent(node) };
    const stride = sheet.isStrided(node) ? sheet.stride(node) : size;
    return { size, span: stride * BigInt(sheet.count(node) - 1) + size };
  }

  #offsetBehind(node: number, end: bigint) {
    const step = stepOf(this.#sheet.rule(node), this.#extentOf(node));
    return ((end + step - 1n) / step) * step;
  }

  /** Moves what follows a node, up to one with a place in the text or with a change of its own. */
  #follow(after: number, until: number, end: bigint, runs: Run[]) {
    const sheet = this.#sheet;
    let last = after;
    let node = sheet.end(after);
    let distance = end - sheet.endOffset(after);
    while (node < until && distance !== 0n && !sheet.isPlaced(node)) {
      const first = node;
      const level = levelOf(distance & -distance);
      let count = 1;
      if (sheet.level(node) > level) {
        const start = sheet.endOffset(last) + distance;
        distance = this.#offsetBehind(node, start) - sheet.offset(node);
        last = node;
        node = sheet.end(node);
      } else {
        for (count = 0; node < until && sheet.level(node) <= level; count += 1) {
          last = node;
          node = sheet.end(node);
        }
      }
      if (distance !== 0n) runs.push({ first, last, count, distance });
    }
    return { node, end: sheet.endOffset(last) + distance };
  }

  /** Places the nodes of a container, and tells whether that gives it another size. */
  #place(container: number) {
    const sheet = this.#sheet;
    const { offsets, ends, gone } = this.#placing;
    const changed = inOrder(this.#changed.get(container) ?? []);
    const stop = container < 0 ? sheet.size : sheet.end(container);
    const isFixed = container < 0 || sheet.kind(container) === "mem";
    const runs: Run[] = [];
    let size = ends?.get(container) ?? 0n;
    let [node, end] = [container + 1, 0n];
    for (const [index, one] of changed.entries()) {
      if (node < one) {
        if (!isFixed) size = largest(size, sheet.largestEnd(node, one));
        end = sheet.endOffset(sheet.before(one));
      }
      if (gone?.has(one) !== true) {
        const own = offsets?.has(one) || !sheet.isPlaced(one) ? undefined : sheet.offset(one);
        const offset = own ?? offsets?.get(one) ?? this.#offsetBehind(one, end);
        const distance = offset - sheet.offset(one);
        if (distance !== 0n) runs.push({ first: one, last: one, count: 1, distance });
        end = offset + this.#extentOf(one).span;
        size = largest(size, end);
      }
      ({ node, end } = this.#follow(one, changed[index + 1] ?? stop, end, runs));
      size = largest(size, end);
    }
    if (runs.length > 0) this.#runs.set(container, runs);
    if (isFixed) return false;
    if (node < stop) size = largest(size, sheet.largestEnd(node, stop));
    if (size === sheet.bytes(container)) return false;
    this.#sizes.set(container, size);
    if (sheet.count(container) > 1 && !sheet.isStrided(container)) this.stretched.add(container);
    return true;
  }

  /** What moves, in the order of the text for each container. */
  get runs(): readonly Run[] {
    return [...this.#runs.values()].flat();
  }

  #runOf(node: number) {
    const runs = this.#runs.get(this.#sheet.parent(node)) ?? [];
    const run = runs[runs.findLastIndex(({ first }) => first <= node)];
    return run && node <= run.last ? run : undefined;
  }

  offset(node: number) {
    return this.#sheet.offset(node) + (this.#runOf(node)?.distance ?? 0n);
  }

  /** The address with what moves the containers around the node. */
  address(node: number) {
    let address = 0n;
    for (let around = node; around >= 0; around = this.#sheet.parent(around)) {
      address += this.offset(around);
    }
    return address;
  }

  /**
   * The first node of a container that comes onto another one, and that one. Two that had bytes
   * together before can keep them.
   */
  clashIn(container: number): readonly [node: number, other: number] | undefined {
    const sheet = this.#sheet;
    const runs = this.#runs.get(container) ?? [];
    const ranges = this.#rangesOf(runs);
    if (ranges.length === 0) return undefined;
    const alone = new Set(ranges.flatMap(({ run, isAlone }) => (isAlone ? [run] : [])));
    const last = ranges.reduce((most, { to }) => (to > most ? to : most), 0n);
    const end = sheet.address(container) + last;
    const stop = container < 0 ? sheet.size : sheet.end(container);
    let next = 0;
    for (let other = container + 1; other < stop; other = sheet.end(other)) {
      while ((runs[next]?.last ?? stop) < other) next += 1;
      const run = runs[next];
      const own = run && run.first <= other ? run : undefined;
      if (own && alone.has(own)) {
        other = own.last;
        continue;
      }
      // Most of the nodes are behind all that moves, and this is the fastest way to know it.
      if (!own && sheet.address(other) >= end) continue;
      if (this.#placing.gone?.has(other)) continue;
      const from = sheet.offset(other) + (own?.distance ?? 0n);
      const to = from + this.#extentOf(other).span;
      const at = lastBefore(ranges, to);
      const found = ranges[at]?.run === own ? ranges[at - 1] : ranges[at];
      if (!found || found.to <= from) continue;
      const node = this.#meeting(found.run, { other, from, to });
      if (node !== undefined) return [node, other];
    }
    return undefined;
  }

  /** The bytes that each run gets, from the lowest up. */
  #rangesOf(runs: readonly Run[]): readonly Range[] {
    const sheet = this.#sheet;
    const ranges = runs
      .map((run) => ({
        run,
        from: sheet.offset(run.first) + run.distance,
        to: sheet.offset(run.last) + run.distance + this.#extentOf(run.last).span,
      }))
      .toSorted((one, other) => (one.from < other.from ? -1 : 1));
    let end = 0n;
    return ranges.map((range, index) => {
      const next = ranges[index + 1];
      const isAlone = end <= range.from && (!next || range.to <= next.from);
      end = largest(end, range.to);
      return { ...range, isAlone };
    });
  }

  /** The node of a run that has bytes in a range, and had none with the node there before. */
  #meeting({ first, last, distance }: Run, range: { other: number; from: bigint; to: bigint }) {
    const sheet = this.#sheet;
    const { other } = range;
    for (let node = first; node <= last; node = sheet.end(node)) {
      const [from, to] = [sheet.offset(node), sheet.endOffset(node)];
      const start = from + distance;
      const isNow = start < range.to && range.from < start + this.#extentOf(node).span;
      const wasThere = from < sheet.endOffset(other) && sheet.offset(other) < to;
      if (isNow && !wasThere) return node;
    }
    return undefined;
  }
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

/** Some nodes or fields that stand one behind the other, from the one with this path. */
export interface Told {
  readonly path: string;
  readonly count: number;
}

/** What moves with an edit: for the user as `+ Q1, Q2, 5 more`, and for the Worker by path. */
export interface Moves {
  readonly label: readonly Part[];
  readonly told: readonly Told[];
}

/** What moves beside the nodes that the edit is for. */
export function movesIn(
  sheet: Sheet,
  layout: Layout,
  own: Pick<ReadonlySet<number>, "has"> = new Set(),
): Moves {
  const arrays = [...layout.stretched].map((node) => ({ first: node, last: node, count: 1 }));
  const runs = [...layout.runs, ...arrays]
    .filter(({ first, count }) => count > 1 || !own.has(first))
    .toSorted((one, other) => one.first - other.first);
  const names = new Set<number>();
  /** The registers of a container without a row stand for it. */
  const show = (first: number, last: number) => {
    for (let node = first; node <= last; node = sheet.end(node)) {
      if (sheet.isFlat(node)) show(node + 1, sheet.end(node) - 1);
      else names.add(sheet.nameId(node));
    }
  };
  for (const { first, last } of runs) show(first, last);
  return {
    label: othersIn(
      [...names.values().take(2)].map((id) => sheet.nameWith(id)),
      names.size,
    ),
    told: runs.map(({ first, count }) => ({ path: sheet.path(first), count })),
  };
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
    label: othersIn(names),
    told: nodes.flatMap((node) =>
      names.map((name) => ({ path: `${sheet.path(node)}.${name}`, count: 1 })),
    ),
  };
}
