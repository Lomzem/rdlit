import { expect, test } from "bun:test";
import {
  array,
  assert,
  boolean,
  constantFrom,
  integer,
  property,
  string,
  tuple,
  type Arbitrary,
} from "fast-check";
import { balancedName, blocksOf, fieldLabel, shortName, wordsOf, type Word } from "./strip.ts";

function numbers(count: number) {
  return Array.from({ length: count }, (_, index) => index);
}

function bitsOf(field: number, lsb: number, msb: number) {
  return numbers(msb - lsb + 1).map((index) => `${field}:${lsb + index}`);
}

/** Fields from bit 0 up, each with a gap before it. */
const layout = tuple(
  constantFrom(8, 16, 32, 64, 128),
  array(tuple(integer({ min: 0, max: 9 }), integer({ min: 1, max: 40 })), { maxLength: 12 }),
).map(([width, sizes]) => {
  let next = 0;
  const fields = sizes.flatMap(([gap, bits]) => {
    const lsb = next + gap;
    next = lsb + bits;
    return next > width ? [] : [{ lsb, msb: next - 1 }];
  });
  return { width, fields };
});

type Fields = (typeof layout extends Arbitrary<infer Value> ? Value : never)["fields"];

/** The field and the bit number of each cell of a strip, by its column. */
function cellsOf(fields: Fields, word: Word) {
  const { first, step } = word.numbers;
  return blocksOf(fields, word).flatMap(({ field, column, bits }) => {
    expect(column).toBeGreaterThanOrEqual(word.column);
    expect(column + bits).toBeLessThanOrEqual(word.column + word.bits);
    return numbers(bits).map((index) => `${field}:${first + step * (column - 1 + index)}`);
  });
}

test("each bit of a field has one cell, in the column of its number, and no other bit has one", () =>
  assert(
    property(layout, boolean(), ({ width, fields }, msb0) => {
      const words = wordsOf(width, msb0);
      const cells = words.flatMap((word) => cellsOf(fields, word));
      const bits = fields.flatMap(({ lsb, msb }, field) =>
        msb0 ? bitsOf(field, width - 1 - msb, width - 1 - lsb) : bitsOf(field, lsb, msb),
      );
      expect(cells.toSorted()).toEqual(bits.toSorted());
      expect(words.reduce((sum, word) => sum + word.bits, 0)).toBe(width);
      expect(words.at(-1)?.low).toBe(0);
    }),
  ));

const name = string({ unit: constantFrom("a", "W", "_", "7"), minLength: 1, maxLength: 60 });
/** A wide letter and a narrow one, as in the real font. */
const measure = (text: string) => 6 * text.length + 5 * (text.split("W").length - 1);

test("a short name fits, keeps both ends and is as long as the room allows", () => {
  return assert(
    property(name, integer({ min: 60, max: 400 }), (full, room) => {
      const short = shortName(full, room, measure);
      if (measure(full) < room) {
        expect(short).toBe(full);
        return;
      }
      const [start = "", end = ""] = short.split("…");
      expect(full.startsWith(start) && full.endsWith(end)).toBe(true);
      expect(end.length).toBeGreaterThanOrEqual(Math.min(3, full.length));
      expect(measure(short)).toBeLessThanOrEqual(Math.max(room, measure(`…${end}`)));
      const longer = `${full.slice(0, start.length + 1)}…${end}`;
      expect(start.length + end.length >= full.length || measure(longer) > room).toBe(true);
    }),
  );
});

test("a balanced name fits and keeps both ends", () => {
  return assert(
    property(name, integer({ min: 60, max: 400 }), (full, room) => {
      const short = balancedName(full, room, measure);
      const [start = "", end = full] = short.split("…");
      expect(measure(short)).toBeLessThanOrEqual(room);
      expect(full.startsWith(start) && full.endsWith(end)).toBe(true);
    }),
  );
});

test("the label of a field fits in its bits or is not there", () => {
  return assert(
    property(name, integer({ min: 4, max: 400 }), (full, room) => {
      const label = fieldLabel(full, room, measure);
      const [start = "", end] = label.split("…");
      if (label !== "") expect(measure(label)).toBeLessThanOrEqual(room - 8);
      if (label === "") expect(measure(full)).toBeGreaterThan(room - 8);
      else if (end === undefined) expect(label).toBe(full);
      else expect([start.length >= 3, full.endsWith(end)]).toEqual([true, true]);
    }),
  );
});
