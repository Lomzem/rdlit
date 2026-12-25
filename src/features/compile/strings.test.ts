import { expect, test } from "bun:test";
import { oneLine } from "./strings.ts";

const PARTS = [
  { text: "+ ", isName: false },
  { text: "B", isName: true },
  { text: ", ", isName: false },
  { text: "A_LONG_NAME_ONE", isName: true },
  { text: ", 2 more", isName: false },
];

test.each([
  [40, "+ B, A_LONG_NAME_ONE, 2 more"],
  [20, "+ B, A_L…ONE, 2 more"],
  [16, "+ B, A…E, 2 more"],
  [5, "+ B, A…E, 2 more"],
])("in %i characters, only the long name gets shorter", (room, line) => {
  expect(oneLine(PARTS, room, (text) => text.length)).toBe(line);
});
