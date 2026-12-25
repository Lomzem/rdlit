import { Deferred, Effect } from "effect";
import { startCompiler, type Sheet } from "#features/compile";
import { editableOf, openDocument } from "#features/documents";

/** The map of a text. */
export function sheetOf(text: string): Promise<Sheet> {
  const compile = Effect.gen(function* () {
    const answered = yield* Deferred.make<Sheet>();
    yield* startCompiler(editableOf(openDocument("test.rdl", text)), ({ sheet }) => {
      if (sheet) Deferred.doneUnsafe(answered, Effect.succeed(sheet));
    });
    return yield* Deferred.await(answered);
  });
  return Effect.runPromise(Effect.scoped(compile));
}

export function nodesOf(sheet: Sheet) {
  return Array.from({ length: sheet.size }, (_, node) => node);
}

/** The node with this name, or -1. */
export function nodeNamed(sheet: Sheet, name: string) {
  return nodesOf(sheet).findIndex((node) => sheet.name(node) === name);
}
