import { presentableDiff } from "@codemirror/merge";

/** A part of mine that stands for a part of theirs. */
export interface Pair {
  readonly fromA: number;
  readonly toA: number;
  readonly fromB: number;
  readonly toB: number;
}

/** Beyond the first limit, a comparison by characters gives one large difference. */
const PRECISION = { scanLimit: 2_000, timeout: 200 };
const MOST_CHARACTERS = 16_000;

interface Lines {
  readonly all: readonly string[];
  /** Where each line starts, and at the end the length of the text. */
  readonly starts: readonly number[];
}

function linesOf(text: string): Lines {
  const all = text.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
  const starts = [0];
  for (const line of all) starts.push((starts.at(-1) ?? 0) + line.length);
  return { all, starts };
}

/** The place of each line that is there only once. */
function onlyOnes(lines: readonly string[], from: number, to: number) {
  const places = new Map<string, number>();
  for (let at = from; at < to; at += 1) {
    const line = lines[at] ?? "";
    places.set(line, places.has(line) ? -1 : at);
  }
  return places;
}

/** The longest run of pairs that also ascends in `b`. The pairs ascend in `a`. */
function ascending(pairs: readonly (readonly [a: number, b: number])[]) {
  const ends: number[] = [];
  const before = pairs.map(([, b], index) => {
    let [low, high] = [0, ends.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((pairs[ends[middle] ?? 0]?.[1] ?? 0) < b) low = middle + 1;
      else high = middle;
    }
    ends[low] = index;
    return ends[low - 1];
  });
  const run: (readonly [a: number, b: number])[] = [];
  for (let at = ends.at(-1); at !== undefined; at = before[at]) run.push(pairs[at] ?? [0, 0]);
  return run.toReversed();
}

/** Lines that are the same and that both texts have only once here. */
function anchorsOf(a: Lines, b: Lines, { fromA, toA, fromB, toB }: Pair) {
  const inB = onlyOnes(b.all, fromB, toB);
  const pairs = [...onlyOnes(a.all, fromA, toA)].flatMap(([line, at]) => {
    const other = inB.get(line) ?? -1;
    return at >= 0 && other >= 0 ? [[at, other] as const] : [];
  });
  return ascending(pairs);
}

/** Without the lines that are the same at both ends. */
function trimmed(a: Lines, b: Lines, { fromA, toA, fromB, toB }: Pair): Pair {
  let [startA, startB, endA, endB] = [fromA, fromB, toA, toB];
  while (startA < endA && startB < endB && a.all[startA] === b.all[startB]) {
    startA += 1;
    startB += 1;
  }
  while (endA > startA && endB > startB && a.all[endA - 1] === b.all[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  return { fromA: startA, toA: endA, fromB: startB, toB: endB };
}

/** The runs of lines that differ, in order. */
function* gapsOf(a: Lines, b: Lines, whole: Pair): Generator<Pair> {
  const gap = trimmed(a, b, whole);
  if (gap.fromA === gap.toA && gap.fromB === gap.toB) return;
  const anchors = anchorsOf(a, b, gap);
  if (anchors.length === 0) {
    yield gap;
    return;
  }
  let { fromA, fromB } = gap;
  for (const [toA, toB] of anchors) {
    yield* gapsOf(a, b, { fromA, toA, fromB, toB });
    [fromA, fromB] = [toA + 1, toB + 1];
  }
  yield* gapsOf(a, b, { ...gap, fromA, fromB });
}

/** So many different characters are too much, but a line can still stand for a line. */
function smaller(a: Lines, b: Lines, gap: Pair): readonly Pair[] {
  const lines = gap.toA - gap.fromA;
  const size = (a.starts[gap.toA] ?? 0) - (a.starts[gap.fromA] ?? 0);
  if (size <= MOST_CHARACTERS || lines !== gap.toB - gap.fromB) return [gap];
  return Array.from({ length: lines }, (_, line) => {
    const [fromA, fromB] = [gap.fromA + line, gap.fromB + line];
    return { fromA, toA: fromA + 1, fromB, toB: fromB + 1 };
  });
}

/**
 * The smallest differences of two texts, in order. A comparison by characters alone gives up on
 * many differences, so the lines that both texts have only once divide them first.
 */
export function pairsOf(mine: string, theirs: string): readonly Pair[] {
  const [a, b] = [linesOf(mine), linesOf(theirs)];
  const whole = { fromA: 0, toA: a.all.length, fromB: 0, toB: b.all.length };
  return [...gapsOf(a, b, whole)]
    .flatMap((gap) => smaller(a, b, gap))
    .flatMap((gap) => {
      const [startA = 0, startB = 0] = [a.starts[gap.fromA], b.starts[gap.fromB]];
      const part = mine.slice(startA, a.starts[gap.toA]);
      return presentableDiff(part, theirs.slice(startB, b.starts[gap.toB]), PRECISION).map(
        ({ fromA, toA, fromB, toB }) => ({
          fromA: startA + fromA,
          toA: startA + toA,
          fromB: startB + fromB,
          toB: startB + toB,
        }),
      );
    });
}
