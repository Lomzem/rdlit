import { ChangeSet } from "@codemirror/state";

export const LINE_BREAK = "\n";

/**
 * Offsets count UTF-16 units of the exact text, so a CRLF line break is two units. A list of
 * changes applies in order, each change to the result of the one before.
 */
export interface Change {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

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
