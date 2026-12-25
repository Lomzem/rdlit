import { expect, test } from "bun:test";
import { Text } from "@codemirror/state";
import { array, assert, constantFrom, nat, property, record, string } from "fast-check";
import { changeSetOf, withChanges, type Change } from "./index.ts";

const insert = string({ unit: constantFrom("a", "b", "\n", "é"), maxLength: 4 });
const edit = record({ at: nat(), removed: nat(4), insert });

test("changes one after the other and the set of them give the same text", () => {
  void assert(
    property(string({ maxLength: 30 }), array(edit, { maxLength: 12 }), (before, edits) => {
      let now = before;
      const changes = edits.map(({ at, removed, insert: added }): Change => {
        const from = at % (now.length + 1);
        const to = Math.min(now.length, from + removed);
        now = now.slice(0, from) + added + now.slice(to);
        return { from, to, insert: added };
      });
      const set = changeSetOf(changes, before.length);
      expect(set.apply(Text.of(before.split("\n"))).toString()).toBe(now);
      expect(withChanges(before, changes)).toBe(now);
    }),
    { numRuns: 1000 },
  );
});

test("a new layout of a large text takes no minutes", () => {
  const lines = 50_000;
  const down = Array.from({ length: lines }, (_, index) => {
    const from = (lines - 1 - index) * 10;
    return { from, to: from + 2, insert: "    " };
  });
  expect(changeSetOf(down, lines * 10).newLength).toBe(lines * 12);
  expect(withChanges("0123456789".repeat(lines), down)).toHaveLength(lines * 12);
  const up = down.map((_, index) => ({ from: index * 10, to: index * 10 + 4, insert: "  " }));
  expect(changeSetOf(up, lines * 12).newLength).toBe(lines * 10);
}, 2000);

test("a change outside the text is an error", () => {
  for (const [from, to] of [
    [-1, 0],
    [-3, -2],
    [4, 6],
    [6, 6],
    [3, 2],
  ] as const) {
    const wrong = { from, to, insert: "a" };
    expect(() => changeSetOf([wrong], 5)).toThrow(RangeError);
    expect(() => changeSetOf([{ from: 1, to: 1, insert: "" }, wrong], 5)).toThrow(RangeError);
  }
});
