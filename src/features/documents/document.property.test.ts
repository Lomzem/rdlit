import { expect, test } from "bun:test";
import {
  assert,
  array,
  constantFrom,
  nat,
  oneof,
  property,
  record,
  string,
  constant,
} from "fast-check";
import { editableOf, openDocument, type Change } from "./index.ts";

const text = string({ unit: constantFrom("a", "b", "\n", "\r\n", "é", "😀"), maxLength: 12 });
const edit = record({
  at: nat(),
  removed: nat(4),
  insert: text,
  group: constantFrom("typing", undefined),
});
const action = oneof(edit, constant("undo" as const), constant("redo" as const));

function applied(before: string, changes: readonly Change[]) {
  return changes.reduce(
    (now, { from, to, insert }) => now.slice(0, from) + insert + now.slice(to),
    before,
  );
}

test("undo and redo go through the texts that the steps made, and each update tells its change", () => {
  return assert(
    property(text, array(action, { maxLength: 20 }), (start, actions) => {
      const document = editableOf(openDocument("a.rdl", start));
      let followed = start;
      document.subscribe(({ changes, view }) => {
        followed = applied(followed, changes);
        expect(view.revision).toBe(document.view().revision);
      });
      let [past, future]: [string[], string[]] = [[start], []];
      let isTyping = false;

      for (const next of actions) {
        const now = past.at(-1) ?? "";
        if (next === "undo" && past.length > 1) {
          isTyping = false;
          future = [...future, now];
          past = past.slice(0, -1);
        } else if (next === "redo" && future.length > 0) {
          isTyping = false;
          past = [...past, future.at(-1) ?? ""];
          future = future.slice(0, -1);
        }
        if (next === "undo") document.undo();
        else if (next === "redo") document.redo();
        if (typeof next !== "string") {
          const from = next.at % (now.length + 1);
          const change = {
            from,
            to: Math.min(now.length, from + next.removed),
            insert: next.insert,
          };
          document.edit([change], next.group);
          if (change.from === change.to && change.insert === "") continue;
          const after = applied(now, [change]);
          past = isTyping && next.group ? [...past.slice(0, -1), after] : [...past, after];
          isTyping = next.group !== undefined;
          future = [];
        }
        expect(document.text()).toBe(past.at(-1) ?? "");
        expect(followed).toBe(document.text());
        expect(document.length()).toBe(followed.length);
        const { canUndo, canRedo } = document.view();
        expect({ canUndo, canRedo }).toEqual({
          canUndo: past.length > 1,
          canRedo: future.length > 0,
        });
      }
    }),
  );
});

test("a document that refuses an edit says so, and nobody hears of a change", () => {
  const document = editableOf(openDocument("a.rdl", "reg"));
  const heard: string[] = [];
  document.subscribe(() => heard.push(document.text()));
  expect(document.edit([{ from: 2, to: 9, insert: "f" }])).toBe(false);
  expect([document.text(), document.length(), heard]).toEqual(["reg", 3, []]);
  expect(document.edit([{ from: 3, to: 3, insert: "file" }])).toBe(true);
  expect(heard).toEqual(["regfile"]);
});
