import { ChangeSet } from "@codemirror/state";
import type { Change } from "./text.ts";

export const LINE_BREAK = "\n";

/** The next changes that go all up or all down in the text, as changes that happen at once. */
function nextRun(changes: readonly Change[], start: number): readonly Change[] {
  const isBelow = (at: number) => (changes[at]?.to ?? Infinity) <= (changes[at - 1]?.from ?? 0);
  let end = start + 1;
  while (isBelow(end)) end += 1;
  if (end > start + 1) return changes.slice(start, end).toReversed();
  const run: Change[] = [];
  let grown = 0;
  let last = 0;
  for (const { from, to, insert } of changes.slice(start)) {
    if (from < last) break;
    run.push({ from: from - grown, to: to - grown, insert });
    grown += insert.length - (to - from);
    last = from + insert.length;
  }
  return run;
}

/**
 * The changes come one after the other, so each has its place in the text of the ones before it. A
 * new layout has many thousands, and to compose each one alone would take minutes.
 */
export function changeSetOf(changes: readonly Change[], length: number) {
  let set = ChangeSet.empty(length);
  let done = 0;
  while (done < changes.length) {
    const run = nextRun(changes, done);
    set = set.compose(ChangeSet.of(run, set.newLength, LINE_BREAK));
    done += run.length;
  }
  return set;
}

/** The last change in the text comes first, so its offsets hold after each earlier one. */
export function changesOf(set: ChangeSet): readonly Change[] {
  const changes: Change[] = [];
  set.iterChanges((from, to, _fromB, _toB, inserted) =>
    changes.push({ from, to, insert: inserted.sliceString(0, inserted.length, LINE_BREAK) }),
  );
  return changes.toReversed();
}
