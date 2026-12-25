import { nextRun } from "./changes.ts";
import { fits, replaceAll, type Change, type Text } from "./text.ts";

const STEPS_KEPT = 10_000;
const UNITS_KEPT = 16 * 1024 * 1024;
const SPLICE_OVERHEAD = 16;

export interface Splice {
  readonly at: number;
  readonly removed: string;
  readonly inserted: string;
}

export type Entry = { readonly seq: number } & (
  | {
      readonly act: "edit";
      readonly group?: string | undefined;
      readonly splices: readonly Splice[];
    }
  | { readonly act: "undo" }
  | { readonly act: "redo" }
);

/** The newest splice first, so that a long group grows in constant time. */
export interface Chain {
  readonly splice: Splice;
  readonly before: Chain | undefined;
}

export interface Step {
  readonly first: number;
  readonly last: number;
  readonly splices: Chain | undefined;
}

interface Stack {
  readonly step: Step;
  readonly below: Stack | undefined;
}

export interface History {
  readonly text: Text;
  readonly revision: number;
  readonly undo: Stack | undefined;
  readonly redo: Stack | undefined;
  /** The group that the next edit can still join. */
  readonly group: string | undefined;
  /** The position below the oldest step. */
  readonly floor: number;
}

export interface Move {
  readonly history: History;
  readonly entry: Entry;
  readonly changes: readonly Change[];
}

export function historyOf(text: Text): History {
  return { text, revision: 0, undo: undefined, redo: undefined, group: undefined, floor: 0 };
}

/** Undo returns to an earlier position, so equal positions mean equal text. */
export function positionOf({ undo, floor }: History) {
  return undo?.step.last ?? floor;
}

export function chainOf(splices: readonly Splice[]) {
  return splices.reduce<Chain | undefined>((before, splice) => ({ splice, before }), undefined);
}

export function splicesOf({ splices }: Step): Splice[] {
  const newestFirst: Splice[] = [];
  for (let link = splices; link !== undefined; link = link.before) newestFirst.push(link.splice);
  return newestFirst.toReversed();
}

function join(chain: Chain | undefined, next: Splice): Chain {
  if (chain === undefined) return { splice: next, before: undefined };
  const { splice: previous, before } = chain;
  const { length } = previous.inserted;
  const offset = next.at - previous.at;
  const end = offset + next.removed.length;
  if (offset < 0 || end > length) return { splice: next, before: chain };
  const inserted =
    offset === length
      ? previous.inserted + next.inserted
      : previous.inserted.slice(0, offset) + next.inserted + previous.inserted.slice(end);
  return { splice: { ...previous, inserted }, before };
}

function push(history: History, group: string | undefined, splices: readonly Splice[]): Stack {
  const seq = history.revision + 1;
  const { undo } = history;
  if (undo === undefined || group === undefined || group !== history.group) {
    return { step: { first: seq, last: seq, splices: chainOf(splices) }, below: undo };
  }
  const joined = splices.reduce<Chain | undefined>(join, undo.step.splices);
  return { step: { first: undo.step.first, last: seq, splices: joined }, below: undo.below };
}

function apply(text: Text, changes: readonly Change[]) {
  let next = text;
  const removed: string[] = [];
  while (removed.length < changes.length) {
    const { atOnce, isDown } = nextRun(changes, removed.length);
    const before = next;
    if (atOnce.length === 0 || !atOnce.every((change) => fits(change, before))) return undefined;
    const done = replaceAll(before, atOnce);
    next = done.text;
    for (const part of isDown ? done.removed.toReversed() : done.removed) removed.push(part);
  }
  const splices = changes.map(({ from, insert }, index): Splice => ({
    at: from,
    removed: removed[index] ?? "",
    inserted: insert,
  }));
  return { text: next, splices: splices.filter((one) => one.removed !== one.inserted) };
}

export function edit(
  history: History,
  changes: readonly Change[],
  group: string | undefined,
): Move | undefined {
  const applied = apply(history.text, changes);
  if (applied === undefined) return undefined;
  const { text, splices } = applied;
  const entry: Entry = { seq: history.revision + 1, act: "edit", group, splices };
  if (splices.length === 0) return { history, entry, changes: [] };
  const undo = push(history, group, splices);
  return {
    history: { ...history, text, revision: entry.seq, undo, redo: undefined, group },
    entry,
    changes,
  };
}

function forwards(splices: readonly Splice[]): Change[] {
  return splices.map(({ at, removed, inserted }) => ({
    from: at,
    to: at + removed.length,
    insert: inserted,
  }));
}

function backwards(splices: readonly Splice[]): Change[] {
  return splices.toReversed().map(({ at, removed, inserted }) => ({
    from: at,
    to: at + inserted.length,
    insert: removed,
  }));
}

function travel(history: History, act: "undo" | "redo"): Move | undefined {
  const from = history[act];
  const back = act === "undo" ? "redo" : "undo";
  if (from === undefined) return undefined;
  const splices = splicesOf(from.step);
  const changes = act === "undo" ? backwards(splices) : forwards(splices);
  const applied = apply(history.text, changes);
  if (applied === undefined) return undefined;
  const revision = history.revision + 1;
  return {
    history: {
      ...history,
      text: applied.text,
      revision,
      group: undefined,
      [act]: from.below,
      [back]: { step: from.step, below: history[back] },
    },
    entry: { seq: revision, act },
    changes,
  };
}

export function undoLast(history: History) {
  return travel(history, "undo");
}

export function redoLast(history: History) {
  return travel(history, "redo");
}

function replay(history: History, entry: Entry): Move | undefined {
  if (entry.seq !== history.revision + 1) return undefined;
  if (entry.act !== "edit") return travel(history, entry.act);
  return edit(history, forwards(entry.splices), entry.group);
}

/** One move for each entry, or nothing if an entry does not follow the one before it. */
export function replayAll(history: History, entries: readonly Entry[]) {
  const moves: Move[] = [];
  for (const entry of entries) {
    const move = replay(moves.at(-1)?.history ?? history, entry);
    if (move === undefined) return undefined;
    moves.push(move);
  }
  return moves;
}

function sizeOf(step: Step) {
  return splicesOf(step).reduce(
    (sum, { removed, inserted }) => sum + removed.length + inserted.length + SPLICE_OVERHEAD,
    0,
  );
}

function listOf(stack: Stack | undefined): Step[] {
  const steps: Step[] = [];
  for (let top = stack; top !== undefined; top = top.below) steps.push(top.step);
  return steps;
}

function stackOf(topFirst: readonly Step[]): Stack | undefined {
  return topFirst.reduceRight<Stack | undefined>((below, step) => ({ step, below }), undefined);
}

/** Keeps the newest step, and older ones while all steps stay within the limits. */
export function trim(history: History): History {
  const undoable = listOf(history.undo);
  const redoable = listOf(history.redo);
  let units = redoable.reduce((sum, step) => sum + sizeOf(step), 0);
  let kept = 0;
  for (const step of undoable) {
    units += sizeOf(step);
    if (kept > 0 && (units > UNITS_KEPT || kept + redoable.length >= STEPS_KEPT)) break;
    kept += 1;
  }
  const dropped = undoable[kept];
  if (dropped === undefined) return history;
  return { ...history, undo: stackOf(undoable.slice(0, kept)), floor: dropped.last };
}

/** The steps in the order of their edits, and how many of them are done. */
export function timelineOf(history: History) {
  const done = listOf(history.undo).toReversed();
  return { steps: [...done, ...listOf(history.redo)], done: done.length };
}

export function stacksOf(steps: readonly Step[], done: number) {
  return { undo: stackOf(steps.slice(0, done).toReversed()), redo: stackOf(steps.slice(done)) };
}
