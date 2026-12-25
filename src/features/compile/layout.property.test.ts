import { expect, test } from "bun:test";
import { assert, nat, option, property } from "fast-check";
import { maps, mapText, RUNS } from "../../../tests/support/maps.ts";
import { Layout } from "./layout.ts";
import { startReader } from "./reader.ts";
import { Sheet } from "./sheet.ts";

function sheetOf(text: string) {
  const answer = startReader().answer({
    map: undefined,
    bases: [],
    number: 1,
    partial: false,
    text,
  });
  return "shown" in answer && answer.shown ? new Sheet(answer.shown.columns) : undefined;
}

const targets = option(nat(40), { nil: undefined, freq: 4 });

test("the page puts each node where the library puts it after an edit", () => {
  let [checked, moves, clashes, unseen] = [0, 0, 0, 0];
  const compared = assert(
    property(maps, nat(), targets, (map, at, to) => {
      const text = mapText(map);
      const before = sheetOf(text);
      if (!before) return;
      const node = at % before.size;
      // Only maps stand there, and an edit moves registers.
      if (map.isBridge && before.parent(node) < 0) return;
      // The Worker compares these, because the page does not know of what is before an address.
      if (to === undefined && before.isPlaced(node) && text.includes("ispresent")) return;
      const target =
        to === undefined ? undefined : (before.offset(node) & ~0xffn) + BigInt(to * 16);
      const written = mapText(map, { node, to: target });
      const after = sheetOf(written);
      const layout = new Layout(before, { offsets: new Map([[node, target]]) });
      if (layout.unseen !== undefined) {
        unseen += 1;
        return;
      }
      // The library gives no map if two registers overlap.
      const isClash = layout.clash([before.parent(node)]) !== undefined;
      clashes += Number(isClash);
      expect(isClash || layout.overflow !== undefined).toBe(after === undefined);
      if (!after) return;
      checked += 1;
      moves += layout.runs.reduce((sum, { count }) => sum + count, 0);
      const nodes = Array.from({ length: before.size }, (_, one) => one);
      const places = nodes.map((one) => {
        const isStretched = layout.stretched.has(one);
        return { path: before.path(one), offset: layout.offset(one), isStretched };
      });
      const wanted = nodes.map((one) => {
        const isStretched = before.count(one) > 1 && before.stride(one) !== after.stride(one);
        return { path: after.path(one), offset: after.offset(one), isStretched };
      });
      expect(places).toEqual(wanted);
    }),
    RUNS,
  );
  if (process.env["RUNS"]) console.log({ checked, moves, clashes, unseen });
  expect(checked).toBeGreaterThan(50);
  expect(moves).toBeGreaterThan(checked / 2);
  if (process.env["RUNS"]) expect(clashes).toBeGreaterThan(0);
  return compared;
});
