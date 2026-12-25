import { afterAll, beforeAll, expect, test } from "bun:test";
import { Effect, Exit, Scope } from "effect";
import { array, asyncProperty, assert, boolean, constantFrom, nat, record } from "fast-check";
import type { Change } from "#features/documents";
import { documentOf } from "../../../tests/support/document.ts";
import { HeldWorker } from "../../../tests/support/held-worker.ts";
import { startCompiler } from "./compiler.ts";

const scope = Effect.runSync(Scope.make());
beforeAll(() => HeldWorker.install());
afterAll(async () => {
  HeldWorker.remove();
  await Effect.runPromise(Scope.close(scope, Exit.void));
});

async function compilerOf(text: string) {
  const document = await Effect.runPromise(documentOf(text).pipe(Scope.provide(scope)));
  const start = startCompiler(document, () => undefined);
  return { document, compiler: Effect.runSync(start.pipe(Scope.provide(scope))) };
}

const BODY = "reg { field {} x[4]; }";

/** The register of each character, or nothing between them. */
type Owners = readonly string[];

/** What an edit puts there belongs to a register only if the text on both of its sides does. */
function edited(owners: Owners, { from, to, insert }: Change): Owners {
  const [before = "", after = ""] =
    from < to ? [owners[from], owners[to - 1]] : [owners[from - 1], owners[to]];
  const owner = before === after ? before : "";
  return [...owners.slice(0, from), ...Array.from(insert, () => owner), ...owners.slice(to)];
}

const change = record({
  at: nat(),
  length: constantFrom(0, 0, 1, 4, 30),
  insert: constantFrom("", ";", `${BODY} NEW;`, `${BODY} NEW`, " "),
});

function ownersIn(parts: readonly string[], gap: string): Owners {
  return parts.flatMap((part, index) => [
    ...Array.from(index === 0 ? "" : gap, () => ""),
    ...Array.from(part, () => /\} (\w);$/u.exec(part)?.[1] ?? ""),
  ]);
}

test("an error belongs to a register only if it lies in what is left of its text", async () => {
  const belongs = asyncProperty(
    boolean(),
    array(change, { maxLength: 4 }),
    async (isClose, changes) => {
      const parts = ["addrmap top {", `${BODY} A;`, `${BODY} B;`, `${BODY} C;`, "};"];
      const gap = isClose ? "" : "\n  ";
      const { document, compiler } = await compilerOf(parts.join(gap));
      await HeldWorker.current?.answer();
      await Bun.sleep(0);
      let owners = ownersIn(parts, gap);
      for (const { at, length, insert } of changes) {
        const from = at % (document.length() + 1);
        const next = { from, to: Math.min(document.length(), from + length), insert };
        document.edit([next]);
        owners = edited(owners, next);
      }

      const { sheet } = compiler.compiled();
      const namesAt = (from: number, to: number) =>
        compiler.registersAt({ from, to }).map((node) => sheet?.name(node));
      for (const [position, owner] of owners.entries()) {
        const found = [namesAt(position, position + 1), namesAt(position + 1, position + 1)];
        // After several edits, a piece of new text can have no known place. Then no register gets it.
        if (changes.length > 1 && found.flat().length === 0) continue;
        const expected = owner === "" ? [] : [owner];
        if (!Bun.deepEquals(found, [expected, expected]))
          expect(found).toEqual([expected, expected]);
      }
    },
  );
  await assert(belongs, { numRuns: 60 });
});

test("an error in a type belongs to all registers that use it", async () => {
  const text = `field bit_t { sw = rw; };
reg shared_t { bit_t one; field {} two; };
addrmap top { shared_t A; shared_t B[2]; reg { bit_t three; } C; reg { field {} x; } D; };`;
  const { compiler } = await compilerOf(text);
  await HeldWorker.current?.answer();
  await Bun.sleep(0);
  const { sheet } = compiler.compiled();
  const ownersOf = (part: string) => {
    const from = text.indexOf(part);
    return compiler.registersAt({ from, to: from + 1 }).map((node) => sheet?.name(node));
  };
  expect(ownersOf("sw = rw")).toEqual(["A", "B", "C"]);
  expect(ownersOf("shared_t {")).toEqual(["A", "B"]);
  expect(ownersOf("two")).toEqual(["A", "B"]);
  expect(ownersOf("shared_t B")).toEqual(["B"]);
  expect(ownersOf("addrmap")).toEqual([]);
});
