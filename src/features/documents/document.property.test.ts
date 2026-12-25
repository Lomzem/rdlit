import { afterAll, expect, spyOn, test } from "bun:test";
import {
  assert,
  array,
  constantFrom,
  nat,
  oneof,
  asyncProperty,
  record,
  string,
  constant,
} from "fast-check";
import { Effect, Exit, Scope } from "effect";
import { documentOf } from "../../../tests/support/document.ts";
import type { Change } from "./index.ts";

const scope = Effect.runSync(Scope.make());
afterAll(() => Effect.runPromise(Scope.close(scope, Exit.void)));

function opened(content: string) {
  return Effect.runPromise(documentOf(content).pipe(Scope.provide(scope)));
}

const text = string({ unit: constantFrom("a", "b", "\n", "\r\n", "é", "😀"), maxLength: 12 });
const edit = record({
  at: nat(),
  removed: nat(4),
  insert: text,
  group: constantFrom("typing", undefined),
});
const action = oneof(edit, constant("undo" as const), constant("redo" as const));

function applied(before: string, changes: readonly Change[]) {
  return changes.reduce(
    (now, { from, to, insert }) => now.slice(0, from) + insert + now.slice(to),
    before,
  );
}

test("undo and redo go through the texts that the steps made, and each update tells its change", () => {
  return assert(
    asyncProperty(text, array(action, { maxLength: 20 }), async (start, actions) => {
      const document = await opened(start);
      let followed = start;
      document.subscribe(({ changes, view }) => {
        followed = applied(followed, changes);
        expect(view.revision).toBe(document.view().revision);
      });
      let [past, future]: [string[], string[]] = [[start], []];
      let isTyping = false;

      for (const next of actions) {
        const now = past.at(-1) ?? "";
        if (next === "undo" && past.length > 1) {
          isTyping = false;
          future = [...future, now];
          past = past.slice(0, -1);
        } else if (next === "redo" && future.length > 0) {
          isTyping = false;
          past = [...past, future.at(-1) ?? ""];
          future = future.slice(0, -1);
        }
        if (next === "undo") document.undo();
        else if (next === "redo") document.redo();
        if (typeof next !== "string") {
          const from = next.at % (now.length + 1);
          const change = {
            from,
            to: Math.min(now.length, from + next.removed),
            insert: next.insert,
          };
          document.edit([change], next.group);
          const after = applied(now, [change]);
          if (after === now) continue;
          past = isTyping && next.group ? [...past.slice(0, -1), after] : [...past, after];
          isTyping = next.group !== undefined;
          future = [];
        }
        expect(document.text()).toBe(past.at(-1) ?? "");
        expect(followed).toBe(document.text());
        expect(document.length()).toBe(followed.length);
        const { canUndo, canRedo } = document.view();
        expect({ canUndo, canRedo }).toEqual({
          canUndo: past.length > 1,
          canRedo: future.length > 0,
        });
      }
    }),
  );
});

test("a document that refuses an edit says so, and nobody hears of a change", async () => {
  const document = await opened("reg");
  const heard: string[] = [];
  document.subscribe(() => heard.push(document.text()));
  expect(document.edit([{ from: 2, to: 9, insert: "f" }])).toBe(false);
  expect([document.text(), document.length(), heard]).toEqual(["reg", 3, []]);
  expect(document.edit([{ from: 3, to: 3, insert: "file" }])).toBe(true);
  expect(heard).toEqual(["regfile"]);
});

/** Longer than the parts in which the document keeps its text. */
const LINES = 30_000;
const LINE = "  reg R;\n";

test("an edit with many changes gives the text of the changes one after the other", () => {
  const place = record({ line: nat(LINES - 1), at: nat(8), removed: nat(12), insert: text });
  return assert(
    asyncProperty(
      array(place, { minLength: 2, maxLength: 12 }),
      constantFrom("up", "down", "any"),
      async (places, order) => {
        const start = LINE.repeat(LINES);
        const sign = { up: 1, down: -1, any: 0 }[order];
        let now = start;
        const changes = places
          .toSorted((one, other) => sign * (one.line - other.line))
          .map(({ line, at, removed, insert }): Change => {
            const from = Math.min(now.length, line * LINE.length + at);
            const change = { from, to: Math.min(now.length, from + removed), insert };
            now = applied(now, [change]);
            return change;
          });
        const document = await opened(start);
        document.edit(changes);
        expect(document.text() === now).toBe(true);
        document.undo();
        expect(document.text() === start).toBe(true);
        document.redo();
        expect(document.text() === now).toBe(true);
      },
    ),
    { numRuns: 60 },
  );
});

test("a new layout of a large text and its undo do not copy the text for each change", async () => {
  const document = await opened(LINE.repeat(LINES));
  const layout = Array.from({ length: LINES }, (_, index) => {
    const from = (LINES - 1 - index) * LINE.length;
    return { from, to: from + 2, insert: "    " };
  });
  using slices = spyOn(String.prototype, "slice");
  document.edit(layout);
  expect(document.text() === `    reg R;\n`.repeat(LINES)).toBe(true);
  document.undo();
  expect(document.text() === LINE.repeat(LINES)).toBe(true);
  const copied = slices.mock.results.reduce((sum, { value }) => sum + String(value).length, 0);
  expect(copied).toBeGreaterThan(0);
  expect(copied).toBeLessThan(20 * LINE.length * LINES);
});
