import { expect, test } from "bun:test";
import { nextValue } from "./enum-draft.ts";

function rows(...values: readonly string[]) {
  return values.map((value) => ({ name: "", value }));
}

test("the next value follows the largest one, and fills a gap if the field has no more", () => {
  expect(nextValue(rows("0x0", "4"), 7n)).toBe(5n);
  expect(nextValue(rows("0x0", "0x7", "?"), 7n)).toBe(1n);
  expect(nextValue(rows("0", "1"), 1n)).toBeUndefined();
  expect(nextValue(rows("0xFFFFFFFFFFFFFFFF"), (1n << 64n) - 1n)).toBe(0n);
});
