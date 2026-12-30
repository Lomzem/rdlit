import { expect, test } from "bun:test";
import { assert, integer, nat, property } from "fast-check";
import type { Sheet } from "#features/compile";
import { nodeNamed, sheetOf } from "../../../tests/support/sheet.ts";
import { find, queryOf } from "./find.ts";
import { formHeight, frameOf, panelMetrics, shownFields } from "./frame.ts";
import { elementsOf, RowList, Rows } from "./rows.ts";

const heights = { folder: 40, register: 30, word: 20, ruler: 10, hit: 16, branch: 24 };
const sheet = await sheetOf(`addrmap top {
  reg { field { sw = rw; } value[8]; } FIRST @ 0x0;
  reg { regwidth = 64; field { sw = rw; } value[64]; } WIDE @ 0x8;
  regfile { reg { field { sw = rw; } value[8]; } A; reg { field { sw = rw; } value[8]; } B; } channel[8] @ 0x100 += 0x20;
  reg { field { sw = rw; } value[8]; } LAST @ 0x10000;
};
`);
const channel = nodeNamed(sheet, "channel");

function rowsOf(openElement: number) {
  const input = { sheet, heights, openElement: () => openElement, hits: undefined };
  return new Rows(new RowList(input));
}

test("the rows follow each other without a gap, and each place belongs to one row", () => {
  return assert(
    property(integer({ min: -1, max: 7 }), nat(), (openElement, place) => {
      const rows = rowsOf(openElement);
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

test("inserting after a row leaves its own height intact and shifts only the rows below it", () => {
  const list = new RowList({ sheet, heights, openElement: () => 2, hits: undefined });
  const all = list.nodes.map((_, row) => row);
  return assert(
    property(nat(300), nat(), (extra, second) => {
      const registers = all.filter((row) => !list.elements[row]);
      const after = registers[second % registers.length] ?? 0;
      const before = new Rows(list);
      const rows = new Rows(list, { after: before.node(after), height: extra });
      expect(rows.insertTop).toBe(before.bottom(after));
      expect(rows.height).toBe(before.height + extra);
      for (const row of all) {
        expect(rows.top(row)).toBe(before.top(row) + (row > after ? extra : 0));
        expect(rows.bodyHeight(row)).toBe(before.bodyHeight(row));
        expect(rows.at(rows.top(row))).toBe(row);
        expect(rows.at(rows.bottom(row) - 1)).toBe(row);
      }
    }),
  );
});

test("an open element of an array shows its registers, and the others stay together", () => {
  const list = (openElement: number) => {
    const rows = rowsOf(openElement);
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
  expect(rowsOf(2).of(channel)).toBe(3);
});

test("a folder has a new heading where the first digits of the address change", async () => {
  const register = "reg { field {} value[8]; }";
  const paged = await sheetOf(
    `addrmap top { ${register} A; ${register} B; ${register} C @ 0x20000; ${register} D; };`,
  );
  const rows = new RowList({ sheet: paged, heights, openElement: () => 0, hits: undefined });
  expect(rows.folders).toEqual([true, false, true, false]);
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

function heightsOf(shown: Sheet, query = "") {
  const hits = query === "" ? undefined : find(shown, queryOf(query));
  const list = new RowList({ sheet: shown, heights, openElement: () => 0, hits });
  const rows = new Rows(list);
  const all = Array.from({ length: rows.length }, (_, row) => row);
  return Object.fromEntries(all.map((row) => [shown.name(rows.node(row)), rows.bodyHeight(row)]));
}

test("a hit in a field has a line for that field", () => {
  expect(heightsOf(sheet, "value")).toMatchObject({ FIRST: 46, WIDE: 76, A: 46 });
  expect(heightsOf(sheet, "first")).toEqual({ FIRST: 30 });
});

test("a strip has its own bit numbers only if the ruler above the map has other ones", async () => {
  const plain = "reg { field {} value[31:0]; } PLAIN;";
  const other = `addrmap { msb0; reg { field {} value[0:31]; } SWAPPED;
    reg { regwidth = 64; field {} value[0:63]; } LONG; } bridge;`;
  expect(heightsOf(await sheetOf(`addrmap top { ${plain} ${other} };`))).toMatchObject({
    PLAIN: 30,
    SWAPPED: 40,
    LONG: 70,
  });
  expect(heightsOf(await sheetOf(`addrmap top { ${other} };`))).toMatchObject({
    SWAPPED: 30,
    LONG: 60,
  });
});

test("only a visible declaration beside a short table needs extra rows", () => {
  expect(shownFields(2)).toBe(2);
  expect(shownFields(2, true)).toBe(4);
  expect(shownFields(6, true)).toBe(6);
  expect(shownFields(20, true)).toBe(10);
});

test("the inspector leaves room for its controls and enum rows", () => {
  for (const width of [390, 900, 1100, 1440]) {
    const frame = frameOf(width, 900, false, true);
    const closed = panelMetrics(frame, undefined);
    const reg = panelMetrics(frame, { kind: "register" });
    const field = panelMetrics(frame, { kind: "field", hasMoves: false });
    const fieldMoves = panelMetrics(frame, { kind: "field", hasMoves: true });
    const enum2 = panelMetrics(frame, { kind: "enum", values: 2, hasMoves: false });
    const enum12 = panelMetrics(frame, { kind: "enum", values: 12, hasMoves: false });

    expect(closed.height).toBe(0);
    expect(reg.height).toBeGreaterThan(0);
    expect(field.height).toBeGreaterThanOrEqual(reg.height);
    expect(panelMetrics(frame, { kind: "field", hasMoves: false }, true).height).toBeGreaterThan(
      reg.height,
    );
    expect(fieldMoves.height).toBe(field.height + frame.fieldRow);
    expect(enum2.height).toBeGreaterThan(field.height);
    expect(enum12.enumRows).toBe(10);
    expect(enum12.height).toBeGreaterThan(enum2.height);

    const hClosed = formHeight(frame, {
      fields: 2,
      words: 1,
      lines: 8,
      panel: undefined,
    });
    const hField = formHeight(frame, {
      fields: 2,
      words: 1,
      lines: 8,
      panel: { kind: "field", hasMoves: false },
    });
    expect(hField).toBeGreaterThan(hClosed);
  }
});

test("previous and next skip containers, collapsed folders and the ends of the map", () => {
  const rows = rowsOf(2);
  const wide = nodeNamed(sheet, "WIDE");
  const last = nodeNamed(sheet, "LAST");
  expect(rows.adjacent(0, -1)).toBeUndefined();
  expect(rows.adjacent(rows.of(last), 1)).toBeUndefined();
  expect(rows.adjacent(rows.of(wide), 1)).toBe(nodeNamed(sheet, "A"));
  expect(rows.adjacent(rows.of(last), -1)).toBe(nodeNamed(sheet, "B"));
  const closed = rowsOf(-1);
  expect(closed.adjacent(closed.of(wide), 1)).toBe(last);
  const firstGroup = rows.group(0);
  const list = new RowList({
    sheet,
    heights,
    openElement: () => 0,
    hits: undefined,
    collapsed: new Set([firstGroup?.key ?? ""]),
  });
  const folded = new Rows(list);
  expect(folded.adjacent(folded.of(nodeNamed(sheet, "A")), -1)).toBeUndefined();
});
