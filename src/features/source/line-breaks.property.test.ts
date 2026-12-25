import { expect, test } from "bun:test";
import { EditorState } from "@codemirror/state";
import { array, assert, constantFrom, nat, property, record, string } from "fast-check";
import { lineBreaks } from "./line-breaks.ts";

const edits = array(
  record({
    at: nat(),
    length: nat(4),
    insert: string({ unit: constantFrom("a", "\n"), maxLength: 4 }),
  }),
  { maxLength: 10 },
);

test("a text with CRLF keeps whole line breaks after each edit, and the caret stays out of them", () => {
  return assert(
    property(
      string({ unit: constantFrom("a", "b", "\r\n"), maxLength: 20 }),
      edits,
      (body, all) => {
        const start = `${body}\r\n`;
        let state = EditorState.create({ doc: start, extensions: lineBreaks(start) });
        for (const { at, length, insert } of all) {
          const from = at % (state.doc.length + 1);
          const to = Math.min(state.doc.length, from + length);
          state = state.update({
            changes: { from, to, insert },
            selection: { anchor: from },
          }).state;
          const text = state.doc.sliceString(0, state.doc.length, "\n");
          expect(text.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/u);
          const { head } = state.selection.main;
          expect(text.slice(head - 1, head + 1)).not.toBe("\r\n");
        }
      },
    ),
  );
});
