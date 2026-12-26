import { expect } from "bun:test";
import { Effect } from "effect";
import {
  startCompiler,
  type Compiled,
  type Declared,
  type MapEdit,
  type Moves,
  type Sheet,
} from "#features/compile";
import { documentOf } from "./document.ts";
import { nodesOf } from "./sheet.ts";

export interface ReadMap {
  readonly sheet: Sheet;
  readonly declared: (node: number) => Declared;
  /** Gives the next map, or why the Worker refuses the edits. */
  readonly edit: (edits: readonly MapEdit[]) => Promise<Sheet | string>;
}

/** Reads one text after the other with one Worker. A text with an error has no map. */
export const startMaps = Effect.gen(function* () {
  const document = yield* documentOf("");
  const next: { show?: (compiled: Compiled) => void } = {};
  const compiler = yield* startCompiler(document, (compiled) => {
    const isCurrent = compiled.revision === document.view().revision;
    if (isCurrent && compiled.progress === "ready") next.show?.(compiled);
  });
  return async (text: string): Promise<ReadMap | undefined> => {
    const { sheet, issues } = await new Promise<Compiled>((resolve) => {
      next.show = resolve;
      // The same text again would make no new revision, so a blank one comes between.
      document.edit([{ from: 0, to: document.length(), insert: "" }]);
      document.edit([{ from: 0, to: 0, insert: text }]);
    });
    if (!sheet || issues.length > 0) return undefined;
    return {
      sheet,
      declared: (node) => {
        const found = compiler.declared({ node, field: -1 });
        if (!found) throw new Error("The text has no such declaration");
        return found;
      },
      edit: (edits) =>
        new Promise((resolve) => {
          compiler.change(edits, (ending) => {
            const after = compiler.compiled().sheet ?? "No map";
            resolve(ending.how === "refused" ? ending.reason : after);
          });
        }),
    };
  };
});

/** Runs a test with the maps of one Worker. */
export function withMaps(
  use: (read: (text: string) => Promise<ReadMap | undefined>) => Promise<void>,
) {
  const run = Effect.flatMap(startMaps, (read) => Effect.promise(() => use(read)));
  return Effect.runPromise(Effect.scoped(run));
}

/** What an edit is, and what the page says of it before Enter. */
export interface Told {
  readonly edits: readonly MapEdit[];
  readonly also: Moves;
  /** The nodes that the edit is for, so the page does not name them. */
  readonly own: readonly number[];
  readonly path: string;
  readonly address: bigint | undefined;
}

export type ElementOf = (container: number) => number;

export function usesOf(sheet: Sheet, nodes: Iterable<number>) {
  return [...nodes].flatMap((node) =>
    sheet.sharedBy({ node, field: -1 }, "address").uses.map((use) => use.node),
  );
}

/** An address near a register, in the open elements. */
export function near(sheet: Sheet, node: number, elementOf: ElementOf, value: number) {
  const start = sheet.addressIn(node, elementOf) - sheet.offset(node);
  return start + (sheet.offset(node) & ~0x3fn) + BigInt(value * 4);
}

/** What the page says that it moves, with each new offset or distance. */
function toldIn(sheet: Sheet, { also, own }: Told) {
  const paths = new Map<string, string>();
  const skipped = new Set(own);
  const add = (node: number, text: string) => {
    if (skipped.has(node)) return;
    const path = sheet.path(node);
    paths.set(path, `${paths.get(path) ?? path}${text}`);
  };
  for (const one of also.told) {
    let node = sheet.nodeAt(one.path);
    if ("stride" in one) {
      add(node, ` += ${one.stride}`);
      continue;
    }
    for (let left = one.count; left > 0; left -= 1) {
      add(node, ` @ ${sheet.offset(node) + one.distance}`);
      node = sheet.end(node);
    }
  }
  return [...paths.values()].toSorted();
}

function movedIn(before: Sheet, after: Sheet, own: readonly number[]) {
  const moved = nodesOf(before).flatMap((node) => {
    const path = before.path(node);
    const now = after.nodeAt(path);
    if (now < 0 || own.includes(node)) return [];
    const isMoved = before.offset(node) !== after.offset(now);
    const isStretched = before.count(node) > 1 && before.stride(node) !== after.stride(now);
    const place = isMoved ? ` @ ${after.offset(now)}` : "";
    const stride = isStretched ? ` += ${after.stride(now)}` : "";
    return place + stride === "" ? [] : [path + place + stride];
  });
  return moved.toSorted();
}

/** Compares the map after an edit with what the page said before it. */
export function expectTold(before: Sheet, after: Sheet, told: Told, elementOf: ElementOf) {
  // The path tells the way through the elements of a move, and the stride comes after the place.
  expect(toldIn(before, told).map(inOrder)).toEqual(movedIn(before, after, told.own));
  if (told.address === undefined) return;
  const elementAfter = (container: number) => {
    const old = before.nodeAt(after.path(container));
    return old < 0 ? 0 : elementOf(old);
  };
  expect(after.addressIn(after.nodeAt(told.path), elementAfter)).toBe(told.address);
}

function inOrder(text: string) {
  return text.replace(/^(\S+)( \+= \d+)( @ \d+)$/u, "$1$3$2");
}

/** The refusals that only the Worker can give: it knows more of what the map does not have. */
export function expectKnown(refusal: string, text: string) {
  // An address and an alignment exclude each other, and no edit goes into a macro.
  const causes: Readonly<Record<string, string>> = {
    "Has %=": " %= ",
    "Not in source": " `ALIGN(",
  };
  expect(text).toContain(causes[refusal] ?? "ispresent");
}
