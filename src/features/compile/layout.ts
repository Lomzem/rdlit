import { finish, type Steps } from "#lib/steps.ts";
import type { Bits, Declaration, ElementOf, Sheet } from "./sheet.ts";
import { othersIn, type Part } from "./strings.ts";

/** What a place is a multiple of beside its unit: nothing, the size of an element, or that of all. */
export const FITS = ["unit", "size", "span"] as const;

/** The containers of one step, and the nodes in one of them. */
const STEP = 32;
const NODES = 512;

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
/** The level of a node behind one that the map does not have, because `ispresent` is false for it. */
export const UNSEEN = 253;

/** The exponent of a step. A node keeps to its step if it moves by a distance of at least its level. */
export function levelOf(step: bigint) {
  return (step & (step - 1n)) === 0n ? step.toString(2).length - 1 : ODD;
}

/** A node behind something that the map does not have, or a container with it. */
interface Unseen {
  readonly place: "before" | "in";
  readonly node: number;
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

/** The place of the last match, or -1. The matches come first in the list. */
function lastOf<T>(all: readonly T[], matches: (one: T) => boolean) {
  let [low, high] = [0, all.length];
  while (low < high) {
    const middle = (low + high) >>> 1;
    const one = all[middle];
    if (one !== undefined && matches(one)) low = middle + 1;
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
  /**
   * A node whose place or size follows from something that the map does not have. No place in the
   * layout is known then.
   */
  unseen: Unseen | undefined;
  /** A memory that is too small for what is in it. */
  overflow: number | undefined;

  private constructor(sheet: Sheet, placing: Placing) {
    this.#sheet = sheet;
    this.#placing = placing;
  }

  static of(sheet: Sheet, placing: Placing) {
    return finish(Layout.steps(sheet, placing));
  }

  /** With a node, the layout has only what counts for the address of that one. */
  static *steps(sheet: Sheet, placing: Placing, only = -1): Steps<Layout> {
    const layout = new Layout(sheet, placing);
    yield* layout.#run(only);
    return layout;
  }

  *#run(only: number): Steps<void> {
    const [sheet, placing] = [this.#sheet, this.#placing];
    /** The containers to place, by their depth, because the inner ones have to be ready first. */
    const open = new Map<number, Set<number>>();
    const until = only < 0 ? sheet.size : this.#endAround(only);
    for (const node of [...(placing.offsets?.keys() ?? []), ...(placing.gone ?? [])]) {
      if (node < until) added(this.#changed, sheet.parent(node), node);
    }
    for (const container of [...this.#changed.keys(), ...(placing.ends?.keys() ?? [])]) {
      if (container < until) added(open, this.#depth(container), container);
    }
    yield;
    let count = 0;
    for (let depth = Math.max(0, ...open.keys()); depth >= 0; depth -= 1) {
      for (const container of open.get(depth) ?? []) {
        if ((count += 1) % STEP === 0) yield;
        if (!(yield* this.#place(container))) continue;
        added(this.#changed, sheet.parent(container), container);
        added(open, depth - 1, sheet.parent(container));
      }
    }
  }

  /** The end of the outermost container around a node. What is behind it has no part in its place. */
  #endAround(node: number) {
    let outermost = node;
    while (this.#sheet.parent(outermost) >= 0) outermost = this.#sheet.parent(outermost);
    return this.#sheet.end(outermost);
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
        if (sheet.level(node) === UNSEEN) this.unseen ??= { place: "before", node };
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
  *#place(container: number): Steps<boolean> {
    const sheet = this.#sheet;
    const { offsets, ends, gone } = this.#placing;
    const changed = inOrder(this.#changed.get(container) ?? []);
    const stop = container < 0 ? sheet.size : sheet.end(container);
    const isFixed = container < 0 || sheet.kind(container) === "mem";
    const runs: Run[] = [];
    let size = ends?.get(container) ?? 0n;
    let [node, end] = [container + 1, 0n];
    for (const [index, one] of changed.entries()) {
      if (index % NODES === NODES - 1) yield;
      if (node < one) {
        if (!isFixed) size = largest(size, sheet.largestEnd(node, one));
        end = sheet.endOffset(sheet.before(one));
      }
      if (gone?.has(one) !== true) {
        const own = offsets?.has(one) || !sheet.isPlaced(one) ? undefined : sheet.offset(one);
        if (offsets?.get(one) === undefined && sheet.level(one) === UNSEEN) {
          this.unseen ??= { place: "before", node: one };
        }
        const offset = own ?? offsets?.get(one) ?? this.#offsetBehind(one, end);
        const distance = offset - sheet.offset(one);
        if (distance !== 0n) runs.push({ first: one, last: one, count: 1, distance });
        end = offset + this.#extentOf(one).span;
        size = largest(size, end);
      } else if (sheet.level(one) === UNSEEN && sheet.followersOf(one).length > 0) {
        this.unseen ??= { place: "before", node: sheet.end(one) };
      }
      ({ node, end } = this.#follow(one, changed[index + 1] ?? stop, end, runs));
      size = largest(size, end);
    }
    if (runs.length > 0) this.#runs.set(container, runs);
    if (container >= 0 && isFixed && size > sheet.bytes(container)) this.overflow ??= container;
    if (isFixed) return false;
    if (node < stop) size = largest(size, sheet.largestEnd(node, stop));
    // Something that the map does not have can be the last one now.
    const hasUnseen =
      sheet.hasUnseenEnd(container) ||
      (size < sheet.bytes(container) && this.#hasUnseen(container));
    if (hasUnseen) this.unseen ??= { place: "in", node: container };
    if (size === sheet.bytes(container)) return false;
    this.#sizes.set(container, size);
    if (sheet.count(container) > 1 && !sheet.isStrided(container)) this.stretched.add(container);
    return true;
  }

  #hasUnseen(container: number) {
    return this.#sheet.membersOf(container).some((node) => this.#sheet.level(node) === UNSEEN);
  }

  /** What moves, in the order of the text for each container. */
  get runs(): readonly Run[] {
    return [...this.#runs.values()].flat();
  }

  #runOf(node: number) {
    const runs = this.#runs.get(this.#sheet.parent(node)) ?? [];
    const run = runs[lastOf(runs, ({ first }) => first <= node)];
    return run && node <= run.last ? run : undefined;
  }

  offset(node: number) {
    return this.#sheet.offset(node) + (this.#runOf(node)?.distance ?? 0n);
  }

  /** The distance of the elements of an array. */
  stride(node: number) {
    const size = this.#sheet.isStrided(node) ? undefined : this.#sizes.get(node);
    return size ?? this.#sheet.stride(node);
  }

  /** The address in the open elements, with what moves the containers around the node. */
  address(node: number, elementOf: ElementOf = () => 0) {
    let address = node < 0 ? 0n : this.offset(node);
    for (let around = this.#sheet.parent(node); around >= 0; around = this.#sheet.parent(around)) {
      address += this.offset(around) + BigInt(elementOf(around)) * this.stride(around);
    }
    return address;
  }

  /** The same for the start of a container. */
  start(container: number, elementOf?: ElementOf) {
    if (container < 0) return 0n;
    const element = BigInt(elementOf?.(container) ?? 0);
    return this.address(container, elementOf) + element * this.stride(container);
  }

  /**
   * The first clash in one of these containers or around a container with another size. An array is
   * there twice if its elements come onto each other.
   */
  *clash(containers: Iterable<number>): Steps<readonly [node: number, other: number] | undefined> {
    const sheet = this.#sheet;
    const around = new Set(containers);
    for (const [node, size] of this.#sizes) {
      around.add(sheet.parent(node));
      if (sheet.count(node) === 1 || !sheet.isStrided(node)) continue;
      const stride = sheet.stride(node);
      if (size > stride && sheet.bytes(node) <= stride) return [node, node];
    }
    let count = 0;
    for (const container of around) {
      if ((count += 1) % STEP === 0) yield;
      // The two sides of a bridge have addresses of their own.
      const found = container < 0 && sheet.isBridge ? undefined : yield* this.clashIn(container);
      if (found) return found;
    }
    return undefined;
  }

  /** What moves in a container, and what gets another size at its place. */
  #touchedIn(container: number): readonly Run[] {
    const runs = this.#runs.get(container) ?? [];
    const resized = [...(this.#changed.get(container) ?? [])]
      .filter((node) => this.#sizes.has(node) && !this.#runOf(node))
      .map((node): Run => ({ first: node, last: node, count: 1, distance: 0n }));
    return [...runs, ...resized].toSorted((one, other) => one.first - other.first);
  }

  /**
   * The first node of a container that comes onto another one, and that one. Two that had bytes
   * together before can keep them.
   */
  *clashIn(container: number): Steps<readonly [node: number, other: number] | undefined> {
    const sheet = this.#sheet;
    const runs = this.#touchedIn(container);
    yield;
    const ranges = this.#rangesOf(runs);
    yield;
    if (ranges.length === 0) return undefined;
    const alone = new Set(ranges.flatMap(({ run, isAlone }) => (isAlone ? [run] : [])));
    const last = ranges.reduce((most, { to }) => (to > most ? to : most), 0n);
    const end = sheet.address(container) + last;
    const stop = container < 0 ? sheet.size : sheet.end(container);
    let next = 0;
    let count = 0;
    for (let other = container + 1; other < stop; other = sheet.end(other)) {
      if ((count += 1) % NODES === 0) yield;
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
      const at = lastOf(ranges, ({ from: start }) => start < to);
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

/**
 * Some nodes or fields that stand one behind the other, from the one with this path, and how far
 * they move. Or an array, and the new distance of its elements.
 */
export type Told =
  | { readonly path: string; readonly count: number; readonly distance: bigint }
  | { readonly path: string; readonly stride: bigint };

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
  const arrays = [...layout.stretched].map((node) => ({
    first: node,
    last: node,
    count: 1,
    stride: layout.stride(node),
  }));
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
    told: runs.map((run) => {
      const path = sheet.path(run.first);
      return "stride" in run
        ? { path, stride: run.stride }
        : { path, count: run.count, distance: run.distance };
    }),
  };
}

/** The same for the fields of some registers, each with its new bits. */
export function fieldMovesIn(
  sheet: Sheet,
  fields: ReadonlyMap<number, Bits>,
  nodes: readonly number[],
): Moves {
  const [first = -1] = nodes;
  const moved = [...fields].map(([field, { lsb }]) => ({
    name: sheet.nameOf({ node: first, field }),
    distance: BigInt(lsb - sheet.field(first, field).lsb),
  }));
  return {
    label: othersIn(moved.map(({ name }) => name)),
    told: nodes.flatMap((node) =>
      moved.map(({ name, distance }) => ({
        path: `${sheet.path(node)}.${name}`,
        count: 1,
        distance,
      })),
    ),
  };
}
