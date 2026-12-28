import { Deferred, Effect } from "effect";
import {
  startCompiler,
  type Compiler,
  type Declaration,
  type Declared,
  type FieldEnums,
  type MapEdit,
  type Sheet,
} from "#features/compile";
import { documentOf } from "./document.ts";
import { withSharedWorker } from "./shared-worker.ts";

type Wanted = (
  sheet: Sheet,
  declared: (declaration: Declaration) => Declared,
  enumsOf: (field: Declaration) => Promise<FieldEnums>,
) => readonly MapEdit[] | Promise<readonly MapEdit[]>;

/** The paths of what has another address or other bits in the second map. */
export function movedBetween(before: Sheet, after: Sheet) {
  return Array.from({ length: before.size }, (_, node) => node).flatMap((node) => {
    const path = before.path(node);
    const now = after.nodeAt(path);
    if (now < 0) return [];
    const isMoved = before.offset(node) !== after.offset(now);
    const fields = before.fields(node).filter((field) => {
      const same = after.fields(now).find(({ name }) => name === field.name);
      return same && same.bits !== field.bits;
    });
    return [...(isMoved ? [path] : []), ...fields.map(({ name }) => `${path}.${name}`)];
  });
}

/** The text and the map after an edit from the page, with the text after one step of undo. */
export function edited(text: string, wanted: Wanted) {
  const run = Effect.gen(function* () {
    const document = yield* documentOf(text);
    const first = yield* Deferred.make<Sheet>();
    let asked:
      | { readonly field: Declaration; readonly tell: (enums: FieldEnums) => void }
      | undefined;
    const compiler: Compiler = yield* startCompiler(
      document,
      ({ sheet, enums }) => {
        if (sheet) Deferred.doneUnsafe(first, Effect.succeed(sheet));
        if (sheet && asked && enums?.isOf(sheet, asked.field)) asked.tell(enums);
      },
      () => {
        const map = compiler.compiled().sheet;
        return asked && map && { about: "enums", places: [map.fieldPlace(asked.field)] };
      },
    );
    /** One field at a time. */
    const enumsOf = (field: Declaration) =>
      new Promise<FieldEnums>((tell) => {
        asked = { field, tell };
        compiler.ask();
      });
    const sheet = yield* Deferred.await(first);
    const declared = (declaration: Declaration) => {
      const found = compiler.declared(declaration);
      if (!found) throw new Error("The text has no such declaration");
      return found;
    };
    const ended = yield* Deferred.make<string>();
    const edits = yield* Effect.promise(async () => wanted(sheet, declared, enumsOf));
    compiler.change(edits, (ending) => {
      const reason = ending.how === "refused" ? ending.reason : "";
      Deferred.doneUnsafe(ended, Effect.succeed(reason));
    });
    const refusal = yield* Deferred.await(ended);
    const after = compiler.compiled().sheet;
    const written = document.text();
    document.undo();
    return { refusal, text: written, before: sheet, after, undone: document.text() };
  });
  return withSharedWorker(() => Effect.runPromise(Effect.scoped(run)));
}
