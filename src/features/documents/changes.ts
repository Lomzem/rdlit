import { ChangeSet } from "@codemirror/state";
import type { Change } from "./text.ts";

export const LINE_BREAK = "\n";

/** Changes that happen at once: all places are in one text, and they come in its order. */
interface Run {
  readonly atOnce: readonly Change[];
  /** Whether they were made from the end of the text to its start. */
  readonly isDown: boolean;
}

/** The next changes that go all up or all down in the text, at least one. Places can be wrong. */
export function nextRun(changes: readonly Change[], start: number): Run {
  const isBelow = (at: number) => (changes[at]?.to ?? Infinity) <= (changes[at - 1]?.from ?? 0);
  let end = start + 1;
  while (isBelow(end)) end += 1;
  if (end > start + 1) return { atOnce: changes.slice(start, end).toReversed(), isDown: true };
  const run: Change[] = [];
  let grown = 0;
  let last = 0;
  for (const { from, to, insert } of changes.slice(start)) {
    if (run.length > 0 && from < last) break;
    run.push({ from: from - grown, to: to - grown, insert });
    grown += insert.length - (to - from);
    last = from + insert.length;
  }
  return { atOnce: run, isDown: false };
}

/**
 * The changes come one after the other, so each has its place in the text of the ones before it. A
 * new layout has many thousands, and to compose each one alone would take minutes.
 */
export function changeSetOf(changes: readonly Change[], length: number) {
  let set = ChangeSet.empty(length);
  let done = 0;
  while (done < changes.length) {
    const { atOnce } = nextRun(changes, done);
    set = set.compose(ChangeSet.of(atOnce, set.newLength, LINE_BREAK));
    done += atOnce.length;
  }
  return set;
}

/** The text after changes that come one after the other. All that happen at once take one copy. */
export function withChanges(text: string, changes: readonly Change[]) {
  let before = text;
  let done = 0;
  while (done < changes.length) {
    const { atOnce } = nextRun(changes, done);
    const parts: string[] = [];
    let end = 0;
    for (const { from, to, insert } of atOnce) {
      parts.push(before.slice(end, from), insert);
      end = to;
    }
    before = parts.join("") + before.slice(end);
    done += atOnce.length;
  }
  return before;
}

/** The last change in the text comes first, so its offsets hold after each earlier one. */
export function changesOf(set: ChangeSet): readonly Change[] {
  const changes: Change[] = [];
  set.iterChanges((from, to, _fromB, _toB, inserted) =>
    changes.push({ from, to, insert: inserted.sliceString(0, inserted.length, LINE_BREAK) }),
  );
  return changes.toReversed();
}
