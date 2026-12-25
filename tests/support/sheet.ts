import { Effect, Queue } from "effect";
import { startCompiler, type Declaration, type Sheet } from "#features/compile";
import { documentOf } from "./document.ts";

/** Gives the maps of texts, one after the other, from one Worker. */
export const startSheets = Effect.gen(function* () {
  const document = yield* documentOf("");
  const sheets = yield* Queue.unbounded<Sheet>();
  yield* startCompiler(document, ({ sheet, revision }) => {
    if (sheet && revision === document.view().revision) Queue.offerUnsafe(sheets, sheet);
  });
  yield* Queue.take(sheets);
  return Effect.fnUntraced(function* (text: string) {
    // The same text again would make no new revision, so a blank one comes between.
    document.edit([{ from: 0, to: document.length(), insert: "" }]);
    document.edit([{ from: 0, to: 0, insert: text }]);
    return yield* Queue.take(sheets);
  });
});

/** The map of a text. */
export function sheetOf(text: string): Promise<Sheet> {
  const read = Effect.flatMap(startSheets, (next) => next(text));
  return Effect.runPromise(Effect.scoped(read));
}

export function nodesOf(sheet: Sheet) {
  return Array.from({ length: sheet.size }, (_, node) => node);
}

export function registersOf(sheet: Sheet) {
  return nodesOf(sheet).filter((node) => sheet.isRegister(node));
}

/** The node with this name or this path, or -1. */
export function nodeNamed(sheet: Sheet, name: string) {
  if (name.includes(".")) return sheet.nodeAt(name);
  return nodesOf(sheet).findIndex((node) => sheet.name(node) === name);
}

/** A field by its name, or -1 for the register alone. */
export function fieldNamed(sheet: Sheet, register: string, field: string): Declaration {
  const node = nodeNamed(sheet, register);
  return { node, field: sheet.fields(node).findIndex(({ name }) => name === field) };
}
