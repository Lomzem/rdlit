import { expect, test } from "bun:test";
import { EditorState } from "@codemirror/state";
import {
  array,
  assert,
  constant,
  constantFrom,
  nat,
  oneof,
  property,
  record,
  string,
} from "fast-check";
import { changeSetOf, changesOf } from "#features/documents";
import { lineBreaks } from "./line-breaks.ts";

const span = { at: nat(), length: nat(4) };
const anyText = string({ unit: constantFrom("a", "b", "\r\n", "\n"), maxLength: 20 });
const steps = array(
  oneof(
    record({
      kind: constant("type" as const),
      ...span,
      insert: string({ unit: constantFrom("a", "\n"), maxLength: 4 }),
    }),
    /** Another tab, the map or another program. */
    record({ kind: constant("change" as const), ...span, insert: anyText }),
    /** Gives the whole text other line breaks, at once or each on its own. */
    record({
      kind: constant("breaks" as const),
      to: constantFrom(["\n"], ["\r\n"], ["\n", "\r\n"], ["\r\n", "\n"]),
      isWhole: constantFrom(true, false),
    }),
    record({ kind: constant("undo" as const) }),
  ),
  { maxLength: 12 },
);

type Change = Parameters<typeof changeSetOf>[0][number];

function withChanges(text: string, changes: readonly Change[]) {
  return changes.reduce(
    (all, { from, to, insert }) => all.slice(0, from) + insert + all.slice(to),
    text,
  );
}

function rangeIn(text: string, { at, length }: { readonly at: number; readonly length: number }) {
  const from = at % (text.length + 1);
  return { from, to: Math.min(text.length, from + length) };
}

/** The changes from the last break to the first one, so that each place holds after the ones before. */
function breakChanges(text: string, to: readonly string[], isWhole: boolean): readonly Change[] {
  const breaks = [...text.matchAll(/\r?\n/gu)].map(({ index, 0: { length } }, place) => ({
    from: index,
    to: index + length,
    insert: to[place % to.length] ?? "\n",
  }));
  const changes = breaks.toReversed();
  return isWhole
    ? [{ from: 0, to: text.length, insert: withChanges(text, changes) }]
    : changes.filter(({ from, to: end, insert }) => text.slice(from, end) !== insert);
}

/** The part of the text that an edit replaces: a line break with two characters goes or stays whole. */
function replaced(text: string, from: number, to: number) {
  const isInside = (at: number) => at > 0 && text.slice(at - 1, at + 1) === "\r\n";
  const first = isInside(from) ? from - 1 : from;
  if (from === to) return [first, first] as const;
  return [first, isInside(to) ? to + 1 : to] as const;
}

/** What typing gives: a new line ends as the line around it does, or else the line above. */
function typed(text: string, { from, to, insert }: Change) {
  const [first, last] = replaced(text, from, to);
  const breaks = [...text.matchAll(/\r?\n/gu)].map(({ index, 0: found }) => ({
    end: index + found.length,
    found,
  }));
  const near = breaks.find(({ end }) => end > from) ?? breaks.at(-1);
  const isCrlf = near?.found === "\r\n";
  const written = isCrlf ? insert.replaceAll("\n", "\r\n") : insert;
  return text.slice(0, first) + written + text.slice(last);
}

test("the editor has the text of the document after typing and after each other change", () => {
  return assert(
    property(anyText, steps, (start, all) => {
      let state = EditorState.create({ doc: start, extensions: lineBreaks });
      let text = start;
      const older: string[] = [];
      const show = (changes: readonly Change[]) => {
        const next = withChanges(text, changes);
        const update = state.update({
          changes: changeSetOf(changes, state.doc.length),
          filter: false,
        });
        ({ state } = update);
        text = next;
      };
      for (const step of all) {
        if (step.kind === "undo") {
          const insert = older.pop();
          if (insert !== undefined) show([{ from: 0, to: text.length, insert }]);
        } else {
          older.push(text);
        }
        if (step.kind === "change") {
          show([{ ...rangeIn(text, step), insert: step.insert }]);
        } else if (step.kind === "breaks") {
          show(breakChanges(text, step.to, step.isWhole));
        } else if (step.kind === "type") {
          const change = { ...rangeIn(text, step), insert: step.insert };
          const update = state.update({ changes: change, selection: { anchor: change.from } });
          const wanted = typed(text, change);
          // The document gets the changes, and never the text.
          text = withChanges(text, changesOf(update.changes));
          expect(text).toBe(wanted);
          ({ state } = update);
          const { head } = state.selection.main;
          expect(text.slice(Math.max(0, head - 1), head + 1)).not.toBe("\r\n");
        }
        expect(state.doc.sliceString(0, state.doc.length, "\n")).toBe(text);
      }
    }),
    { numRuns: 300 },
  );
});
