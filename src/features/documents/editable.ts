import { Text } from "@codemirror/state";
import { Effect, Exit } from "effect";
import { changeSetOf, LINE_BREAK } from "./changes.ts";
import type { Document, Update, View } from "./document.ts";
import type { OutOfRange, ReadOnly } from "./errors.ts";
import type { Change } from "./text.ts";

/** Both count from 1. */
export interface Place {
  readonly line: number;
  readonly column: number;
}

/** A document as the map and the source use it. Only this file knows how a document takes edits. */
export interface Editable {
  readonly view: () => View;
  readonly length: () => number;
  readonly text: () => string;
  readonly placeOf: (position: number) => Place;
  readonly slice: (from: number, to: number) => string;
  /** Calls `listener` before the call that caused the update returns, in the order of revisions. */
  readonly subscribe: (listener: (update: Update) => void) => () => void;
  /** False if the document did not take the edit, for example while another tab writes. */
  readonly edit: (changes: readonly Change[], group?: string) => boolean;
  readonly undo: () => boolean;
  readonly redo: () => boolean;
}

function isDone(effect: Effect.Effect<void, ReadOnly | OutOfRange>) {
  return Exit.isSuccess(Effect.runSyncExit(effect));
}

/** Keeps the lines of the text, which the document does not know. */
export function editableOf(document: Document): Editable {
  let lines = Text.of(document.text().split(LINE_BREAK));
  document.subscribe(({ changes }) => {
    lines = changeSetOf(changes, lines.length).apply(lines);
  });
  return {
    view: document.view,
    text: document.text,
    subscribe: document.subscribe,
    length: () => lines.length,
    placeOf: (position) => {
      const line = lines.lineAt(Math.min(position, lines.length));
      return { line: line.number, column: position - line.from + 1 };
    },
    slice: (from, to) => lines.sliceString(from, to, LINE_BREAK),
    edit: (changes, group) => isDone(document.edit(changes, group)),
    undo: () => isDone(document.undo),
    redo: () => isDone(document.redo),
  };
}
