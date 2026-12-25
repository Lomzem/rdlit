import { Text, type ChangeSet } from "@codemirror/state";
import { Data, Effect } from "effect";
import { changeSetOf, changesOf, LINE_BREAK, type Change } from "./changes.ts";

/** Another tab writes this document. */
export class ReadOnly extends Data.TaggedError("ReadOnly") {}

export class OutOfRange extends Data.TaggedError("OutOfRange") {}

export interface View {
  readonly name: string;
  readonly revision: number;
  /** Another tab writes while it is `read`. No tab writes while it is `free`. */
  readonly access: "write" | "read" | "free";
  /** Whether the text has steps that `undo` can take back to the opened text. */
  readonly edited: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

export interface Update {
  readonly view: View;
  readonly changes: readonly Change[];
}

/** The part of a stored document that the app uses now. This one lives only as long as its page. */
export interface Document {
  readonly view: () => View;
  readonly text: () => string;
  /** Calls `listener` before the call that caused the update returns, in the order of revisions. */
  readonly subscribe: (listener: (update: Update) => void) => () => void;
  /** Consecutive edits with the same group are one undo step. */
  readonly edit: (
    changes: readonly Change[],
    group?: string,
  ) => Effect.Effect<void, ReadOnly | OutOfRange>;
  readonly undo: Effect.Effect<void, ReadOnly>;
  readonly redo: Effect.Effect<void, ReadOnly>;
}

interface Step {
  readonly group: string | undefined;
  readonly inverse: ChangeSet;
}

/** Whether each change lies in the text that the changes before it leave. */
function areInside(changes: readonly Change[], length: number) {
  let end = length;
  return changes.every(({ from, to, insert }) => {
    const isInside = 0 <= from && from <= to && to <= end;
    end += insert.length - (to - from);
    return isInside;
  });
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
    access: "write",
    edited: undoSteps.length > 0,
    canUndo: undoSteps.length > 0,
    canRedo: redoSteps.length > 0,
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
    to.push({ group: undefined, inverse: last.inverse.invert(text) });
    apply(last.inverse, changesOf(last.inverse));
  }

  function edit(changes: readonly Change[], group: string | undefined) {
    const set = changeSetOf(changes, text.length);
    if (set.empty) return;
    const inverse = set.invert(text);
    const last = undoSteps.at(-1);
    if (last && group !== undefined && last.group === group && redoSteps.length === 0) {
      undoSteps[undoSteps.length - 1] = { group, inverse: inverse.compose(last.inverse) };
    } else undoSteps.push({ group, inverse });
    redoSteps.length = 0;
    apply(set, changes);
  }

  return {
    view,
    text: () => (known ??= text.sliceString(0, text.length, LINE_BREAK)),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    edit: (changes, group) =>
      Effect.suspend(() =>
        areInside(changes, text.length)
          ? Effect.sync(() => edit(changes, group))
          : Effect.fail(new OutOfRange()),
      ),
    undo: Effect.sync(() => step(undoSteps, redoSteps)),
    redo: Effect.sync(() => step(redoSteps, undoSteps)),
  };
}
