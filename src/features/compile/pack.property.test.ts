import { expect, test } from "bun:test";
import { assert, property } from "fast-check";
import type { Change } from "#features/documents";
import type { Columns } from "./columns.ts";
import { START, stepped, steps } from "./random-text.ts";
import { startReader } from "./reader.ts";
import { textAt } from "./strings.ts";
import { cutBetween } from "./table.ts";

/** The columns with words in the place of their numbers, which count what earlier texts had. */
function meaningOf(columns: Columns): ReadonlyMap<string, unknown> {
  const { strings, stringEnds, enumeration, enumStart, memberNameId, memberValueId } = columns;
  const text = (id: number) => textAt({ strings, stringEnds }, id);
  const enums = Array.from(enumeration, (id) => {
    if (id === 0) return "";
    const [from, to] = [enumStart[id - 1], enumStart[id]];
    return [memberNameId, memberValueId].flatMap((ids) => Array.from(ids.subarray(from, to), text));
  });
  const told = Object.entries(columns)
    .filter(([name]) => !/^(?:strings|stringEnds|enum.*|member.*)$/u.test(name))
    .map(([name, column]: [string, unknown]): [string, unknown] => [
      name,
      name.endsWith("Id") && column instanceof Uint32Array ? Array.from(column, text) : column,
    ]);
  return new Map([["enums", enums], ...told]);
}

type Text = { readonly text: string } | { readonly changes: readonly Change[] };

function answerOf(reader: ReturnType<typeof startReader>, text: Text) {
  const answer = reader.answer({ map: undefined, bases: [], number: 1, partial: false, ...text });
  if (!("shown" in answer)) return { issues: [], shown: undefined };
  return { issues: answer.issues, shown: answer.shown && meaningOf(answer.shown.columns) };
}

test("changes give the same answer as the whole text, also with rows of the last map", () => {
  let maps = 0;
  const checked = assert(
    property(steps(6, 14), (all) => {
      const reader = startReader();
      expect(answerOf(reader, { text: START }).shown).toBeDefined();
      let [text, sent] = [START, START];
      for (const step of all) {
        const next = stepped(text, step);
        const { from, to, delta } = cutBetween(sent, next);
        const answer = answerOf(reader, {
          changes: [{ from, to, insert: next.slice(from, to + delta) }],
        });
        expect(answer).toEqual(answerOf(startReader(), { text: next }));
        sent = next;
        if (!answer.shown) continue;
        maps += 1;
        text = next;
      }
    }),
    { numRuns: Number(process.env["RUNS"] ?? 8) },
  );
  expect(maps).toBeGreaterThan(15);
  return checked;
});
