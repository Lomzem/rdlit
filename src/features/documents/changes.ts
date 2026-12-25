import { ChangeSet } from "@codemirror/state";
import type { Change } from "./text.ts";

export const LINE_BREAK = "\n";

/** The changes come one after the other, so each has its place in the text of the ones before it. */
export function changeSetOf(changes: readonly Change[], length: number) {
  return changes.reduce(
    (set, change) => set.compose(ChangeSet.of(change, set.newLength, LINE_BREAK)),
    ChangeSet.empty(length),
  );
}

/** The last change in the text comes first, so its offsets hold after each earlier one. */
export function changesOf(set: ChangeSet): readonly Change[] {
  const changes: Change[] = [];
  set.iterChanges((from, to, _fromB, _toB, inserted) =>
    changes.push({ from, to, insert: inserted.sliceString(0, inserted.length, LINE_BREAK) }),
  );
  return changes.toReversed();
}
