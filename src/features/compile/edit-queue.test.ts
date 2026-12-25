import { expect, test } from "bun:test";
import { EditQueue, type Ending } from "./edit-queue.ts";
import type { MapEdit } from "./edits.ts";

function resetAt(from: number, to: number): MapEdit {
  const [own, user] = [
    { from, to },
    { from: from - 10, to: to + 10 },
  ];
  const at = { own, type: { from: from - 5, to }, user, name: "A", around: "R" };
  return { kind: "reset", at, value: 1n };
}

test("edits that wait follow the text, and one without its place ends", () => {
  const queue = new EditQueue(() => undefined);
  const endings: Ending[] = [];
  const settle = (ending: Ending) => void endings.push(ending);
  queue.add({ edits: [resetAt(20, 30)], settle });
  queue.add({ edits: [resetAt(60, 70), resetAt(120, 130)], settle });
  // The first change moves both, and the second one has its place in the text after the first one.
  queue.follow([
    { from: 0, to: 0, insert: "12345" },
    { from: 50, to: 54, insert: "" },
  ]);
  expect(queue.first?.pending.edits).toEqual([resetAt(25, 35)]);
  expect(endings).toEqual([]);
  queue.follow([{ from: 121, to: 131, insert: "" }]);
  expect(endings).toEqual([{ how: "refused", reason: "Source changed" }]);
  expect(queue.first?.pending.edits).toEqual([resetAt(25, 35)]);
  queue.follow([{ from: 20, to: 40, insert: "" }]);
  expect(queue.isEmpty).toBe(true);
});

test("undo takes back only the last of the edits that wait", () => {
  const queue = new EditQueue(() => undefined);
  const endings: string[] = [];
  queue.add({ edits: [resetAt(20, 30)], settle: ({ how }) => endings.push(`first ${how}`) });
  queue.add({ edits: [resetAt(60, 70)], settle: ({ how }) => endings.push(`last ${how}`) });
  expect(queue.dropLast()).toBe(true);
  expect(endings).toEqual(["last dropped"]);
  expect(queue.first?.pending.edits).toEqual([resetAt(20, 30)]);
  expect(queue.dropLast()).toBe(true);
  expect(endings).toEqual(["last dropped", "first dropped"]);
  expect(queue.dropLast()).toBe(false);
});
