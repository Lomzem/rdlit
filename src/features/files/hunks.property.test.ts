import { expect, test } from "bun:test";
import { array, assert, constantFrom, property } from "fast-check";
import type { Change } from "#features/documents";
import { hunksOf, shortened } from "./hunks.ts";

function changed(text: string, changes: readonly Change[]) {
  return changes.reduceRight(
    (now, { from, to, insert }) => now.slice(0, from) + insert + now.slice(to),
    text,
  );
}

const word = constantFrom("0x1", "0x3", "0", "10", "ab", "a", " ", " = ", ";", "\r\n", "[7:0]");
const textOf = array(word, { maxLength: 30 }).map((words) => words.join(""));

test("all differences make one text the other, in order and without an overlap", () => {
  void assert(
    property(textOf, textOf, (mine, theirs) => {
      const changes = hunksOf(mine, theirs).flatMap((hunk) => hunk.changes);
      for (const [index, { from, to }] of changes.entries()) {
        expect(from).toBeLessThanOrEqual(to);
        expect(from).toBeGreaterThanOrEqual(changes[index - 1]?.to ?? 0);
      }
      expect(changed(mine, changes)).toBe(theirs);
    }),
  );
});

test("many differences end in one that has all the rest", () => {
  const mine = Array.from({ length: 300 }, (_, line) => `line ${line} = 1;\n`).join("");
  const theirs = mine.replaceAll("= 1", "= 2");
  const hunks = hunksOf(mine, theirs);
  expect(hunks).toHaveLength(101);
  expect(
    changed(
      mine,
      hunks.flatMap(({ changes }) => changes),
    ),
  ).toBe(theirs);
});

test("a difference has whole numbers and names what they describe", () => {
  const field = "reg { field { sw = rw; } MODE[7:4] = 0x1; } CTRL @ 0x100;";
  const seen = (theirs: string) =>
    hunksOf(field, theirs).map((hunk) => [hunk.property, hunk.mine, hunk.theirs]);
  expect(seen(field.replace("0x1;", "0x3;"))).toEqual([["Reset", "0x1", "0x3"]]);
  expect(seen(field.replace("0x100", "0x180"))).toEqual([["Address", "0x100", "0x180"]]);
  expect(seen(field.replace("7:4", "7:5"))).toEqual([["Bits", "4", "5"]]);
  expect(seen(field.replace("rw", "r"))).toEqual([["sw", "rw", "r"]]);
});

test("a value is one short line", () => {
  expect(shortened("")).toBe("—");
  expect(shortened("\n")).toBe("␣");
  expect(shortened("  a\n  b ")).toBe("a b");
  expect(shortened("x".repeat(30))).toHaveLength(24);
});
