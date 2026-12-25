import { expect, test } from "bun:test";
import { assert, integer, nat, property } from "fast-check";
import { nodeNamed, sheetOf } from "../../../tests/support/sheet.ts";
import { elementsOf, Rows } from "./rows.ts";

const heights = { folder: 40, register: 30, word: 20, hit: 16, branch: 24 };
const sheet = await sheetOf(`addrmap top {
  reg { field { sw = rw; } value[8]; } FIRST @ 0x0;
  reg { regwidth = 64; field { sw = rw; } value[64]; } WIDE @ 0x8;
  regfile { reg { field { sw = rw; } value[8]; } A; reg { field { sw = rw; } value[8]; } B; } channel[8] @ 0x100 += 0x20;
  reg { field { sw = rw; } value[8]; } LAST @ 0x10000;
};
`);
const channel = nodeNamed(sheet, "channel");

function rowsOf(openElement: number, height: number) {
  const node = nodeNamed(sheet, "LAST");
  return new Rows({
    sheet,
    heights,
    openElement: () => openElement,
    hits: undefined,
    open: { node, height },
  });
}

test("the rows follow each other without a gap, and each place belongs to one row", () => {
  return assert(
    property(integer({ min: -1, max: 7 }), nat(300), nat(), (openElement, height, place) => {
      const rows = rowsOf(openElement, height);
      const all = Array.from({ length: rows.length }, (_, row) => row);
      for (const row of all) {
        expect(rows.bottom(row)).toBeGreaterThan(rows.bodyTop(row));
        expect(rows.at(rows.top(row))).toBe(row);
      }
      expect(rows.top(0)).toBe(0);
      expect(rows.bottom(rows.length - 1)).toBe(rows.height);
      const offset = place % rows.height;
      const row = rows.at(offset);
      expect(rows.top(row) <= offset && offset < rows.bottom(row)).toBe(true);
    }),
  );
});

test("an open element of an array shows its registers, and the others stay together", () => {
  const list = (openElement: number) => {
    const rows = rowsOf(openElement, 0);
    return Array.from({ length: rows.length }, (_, row) => {
      const elements = rows.elements(row);
      const name = sheet.name(rows.node(row));
      return elements ? `${name} ${elements.first}-${elements.last}` : name;
    });
  };
  expect(list(-1)).toEqual(["FIRST", "WIDE", "channel 0-7", "LAST"]);
  expect(list(2)).toEqual([
    "FIRST",
    "WIDE",
    "channel 0-1",
    "channel 2-2",
    "A",
    "B",
    "channel 3-7",
    "LAST",
  ]);
  expect(rowsOf(2, 0).of(channel)).toBe(3);
});

test("the runs of an array cover each element once", () => {
  return assert(
    property(integer({ min: 1, max: 50 }), nat(), (count, seed) => {
      const open = (seed % (count + 1)) - 1;
      const runs = elementsOf(count, open);
      expect(runs.at(0)?.first).toBe(0);
      expect(runs.at(-1)?.last).toBe(count - 1);
      for (const [index, { first, last }] of runs.entries()) {
        expect(first).toBeLessThanOrEqual(last);
        expect(runs[index + 1]?.first ?? count).toBe(last + 1);
      }
      expect(runs.filter((run) => run.open).map(({ first }) => first)).toEqual(
        open < 0 ? [] : [open],
      );
    }),
  );
});
