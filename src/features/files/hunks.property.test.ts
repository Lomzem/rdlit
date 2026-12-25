import { expect, test } from "bun:test";
import { array, assert, boolean, constantFrom, property } from "fast-check";
import { hunksOf, shortened, withEnding, type Hunk } from "./hunks.ts";

/** Mine with the text of theirs at each place, from the last one to the first. */
function changed(text: string, hunks: readonly Hunk[]) {
  return hunks.reduceRight(
    (now, { from, to, theirs, isEndings }) =>
      isEndings ? withEnding(now, theirs) : now.slice(0, from) + theirs + now.slice(to),
    text,
  );
}

const word = constantFrom("0x1", "0x3", "0", "10", "ab", "a", " ", " = ", ";", "\n", "\r", "[7:0]");
const line = array(word, { maxLength: 6 }).map((words) => words.join(""));
const textOf = array(line, { maxLength: 20 }).map((lines) => lines.join("\n"));

test("all differences make one text the other, in order and without an overlap", () => {
  void assert(
    property(textOf, textOf, boolean(), (mine, other, hasReturns) => {
      const theirs = hasReturns ? other.replaceAll("\n", "\r\n") : other;
      const hunks = hunksOf(mine, theirs);
      const places = hunks.filter(({ isEndings }) => !isEndings);
      for (const [index, { from, to }] of places.entries()) {
        expect(from).toBeLessThanOrEqual(to);
        expect(from).toBeGreaterThanOrEqual(places[index - 1]?.to ?? 0);
      }
      expect(changed(mine, hunks)).toBe(theirs);
    }),
  );
});

test("each of many differences stands alone", () => {
  const mine = Array.from({ length: 3000 }, (_, at) => `reg R${at} { reset = 1; };\n`);
  const theirs = mine.map((text) => text.replace("= 1", "= 2"));
  const hunks = hunksOf(mine.join(""), theirs.join(""));
  expect(hunks).toHaveLength(3000);
  expect(new Set(hunks.map((hunk) => `${hunk.mine} ${hunk.theirs}`))).toEqual(new Set(["1 2"]));
});

test("a difference has only the lines that differ, also after a line that moved", () => {
  const lines = Array.from({ length: 3000 }, (_, at) => `line ${at};\n`);
  const theirs = [...lines.slice(1, 1500), "new;\n", ...lines.slice(1500), "line 0;\n"];
  expect(
    hunksOf(lines.join(""), theirs.join("")).map(({ mine, theirs: to }) => [mine, to]),
  ).toEqual([
    ["line 0;\n", ""],
    ["", "new;\n"],
    ["", "line 0;\n"],
  ]);
});

test("another ending of all lines is one difference", () => {
  const mine = "reg A;\nreg B;\n";
  const endings = { mine: "LF", theirs: "CRLF", property: "Line endings" };
  expect(hunksOf(mine, mine.replaceAll("\n", "\r\n"))).toMatchObject([endings]);
  expect(hunksOf(mine, "reg A;\r\nreg C;\r\n")).toMatchObject([
    endings,
    { mine: "B", theirs: "C" },
  ]);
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
  expect(shortened("one long line;\nanother long line;\n")).toBe("2 lines");
});
