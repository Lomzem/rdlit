import { ChangeSet, Text } from "@codemirror/state";

const LINE_BREAK = "\n";

/**
 * Offsets count UTF-16 units of the exact text, so a CRLF line break is two units. A list of
 * changes applies in order, each change to the result of the one before.
 */
export interface Change {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

export interface View {
  readonly name: string;
  readonly revision: number;
  /** Whether the text has steps that `undo` can take back to the opened text. */
  readonly edited: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** What `undo` takes back, if that step has a name. */
  readonly undoLabel: string | undefined;
}

export interface EditOptions {
  /** Consecutive edits with the same group are one undo step. */
  readonly group?: string;
  readonly label?: string;
}

/** Both count from 1. */
export interface Place {
  readonly line: number;
  readonly column: number;
}

export interface Update {
  readonly view: View;
  readonly changes: readonly Change[];
}

export interface Document {
  readonly view: () => View;
  readonly length: () => number;
  readonly text: () => string;
  readonly placeOf: (position: number) => Place;
  readonly slice: (from: number, to: number) => string;
  /** Calls `listener` before the call that caused the update returns, in the order of revisions. */
  readonly subscribe: (listener: (update: Update) => void) => () => void;
  readonly edit: (changes: readonly Change[], options?: EditOptions) => void;
  readonly undo: () => void;
  readonly redo: () => void;
}

interface Step {
  readonly group: string | undefined;
  readonly label: string | undefined;
  readonly inverse: ChangeSet;
}

function changeSetOf(changes: readonly Change[], length: number) {
  return changes.reduce(
    (set, change) => set.compose(ChangeSet.of(change, set.newLength, LINE_BREAK)),
    ChangeSet.empty(length),
  );
}

/** The last change in the text comes first, so its offsets hold after each earlier one. */
function changesOf(set: ChangeSet): readonly Change[] {
  const changes: Change[] = [];
  set.iterChanges((from, to, _fromB, _toB, inserted) =>
    changes.push({ from, to, insert: inserted.sliceString(0, inserted.length, LINE_BREAK) }),
  );
  return changes.toReversed();
}

export function openDocument(name: string, content: string): Document {
  let text = Text.of(content.split(LINE_BREAK));
  let known: string | undefined = content;
  let revision = 0;
  const undoSteps: Step[] = [];
  const redoSteps: Step[] = [];
  const listeners = new Set<(update: Update) => void>();

  const view = (): View => ({
    name,
    revision,
    edited: undoSteps.length > 0,
    canUndo: undoSteps.length > 0,
    canRedo: redoSteps.length > 0,
    undoLabel: undoSteps.at(-1)?.label,
  });

  function apply(set: ChangeSet, changes: readonly Change[]) {
    text = set.apply(text);
    known = undefined;
    revision += 1;
    const update = { view: view(), changes };
    for (const listener of listeners) listener(update);
  }

  function step(from: Step[], to: Step[]) {
    const last = from.pop();
    if (!last) return;
    to.push({ group: undefined, label: last.label, inverse: last.inverse.invert(text) });
    apply(last.inverse, changesOf(last.inverse));
  }

  return {
    view,
    length: () => text.length,
    text: () => (known ??= text.sliceString(0, text.length, LINE_BREAK)),
    placeOf: (position) => {
      const line = text.lineAt(Math.min(position, text.length));
      return { line: line.number, column: position - line.from + 1 };
    },
    slice: (from, to) => text.sliceString(from, to, LINE_BREAK),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    edit: (changes, { group, label } = {}) => {
      const set = changeSetOf(changes, text.length);
      if (set.empty) return;
      const inverse = set.invert(text);
      const last = undoSteps.at(-1);
      if (last && group !== undefined && last.group === group && redoSteps.length === 0) {
        undoSteps[undoSteps.length - 1] = { group, label, inverse: inverse.compose(last.inverse) };
      } else undoSteps.push({ group, label, inverse });
      redoSteps.length = 0;
      apply(set, changes);
    },
    undo: () => step(undoSteps, redoSteps),
    redo: () => step(redoSteps, undoSteps),
  };
}
