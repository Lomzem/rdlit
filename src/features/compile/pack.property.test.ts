import { expect, test } from "bun:test";
import { array, assert, constantFrom, nat, property, record } from "fast-check";
import type { Change } from "#features/documents";
import type { Columns } from "./columns.ts";
import { startReader } from "./reader.ts";
import { textAt } from "./strings.ts";
import { cutBetween } from "./table.ts";

const START = `property note { type = string; component = reg | field; };
addrmap chip {
  reg shared_t { field { sw = rw; hw = r; } value[7:0] = 0x5; };
  enum mode_e { off = 0; on = 1; };
  default sw = rw;
  shared_t A @ 0x0;
  shared_t B @ 0x10;
  // a note
  regfile {
    reg { field { encode = mode_e; } mode[2] = 0; field {} rest[31:16]; } CTRL;
    shared_t STATUS[4];
  } channel[2] @ 0x100;
  reg { note = "one"; field { hw = w; } lvl[3:0]; field {} go[9:9] = 1; } C @ 0x200;
  reg { field {} low[3:0] = 1; } D @ 0x220;
  reg { field {} low[3:0] = 1; } E @ 0x240;
  reg inner_t { field {} low[3:0] = 1; } F @ 0x260;
  inner_t G @ 0x270;
  B.value->reset = 7;
  channel.CTRL.mode->reset = 1;
  C.lvl->reset = 2;
};
`;

const LINES = [
  "  // new",
  "  shared_t N;",
  "  reg { field {} low[3:0] = 1; } M @ 0x300;",
  "  regfile { reg { field {} f; } r; } g @ 0x400;",
  "  C.go->reset = 0;",
  "  D.low->reset = 3;",
  "  default hw = r;",
];

/** The start or the end of the match with this number, if there is one. */
function matchIn(text: string, pattern: RegExp, at: number) {
  const matches = [...text.matchAll(pattern)];
  return matches[at % Math.max(1, matches.length)];
}

function replaced(text: string, pattern: RegExp, at: number, insert: (found: string) => string) {
  const match = matchIn(text, pattern, at);
  if (!match) return text;
  return text.slice(0, match.index) + insert(match[0]) + text.slice(match.index + match[0].length);
}

function withLine(text: string, at: number, change: (lines: string[], line: number) => void) {
  const lines = text.split("\n");
  // The first line and the last two hold the text together.
  change(lines, 2 + (at % (lines.length - 4)));
  return lines.join("\n");
}

/** What a person does to a text. Most of these steps give another valid one. */
const STEPS: Readonly<Record<string, (text: string, at: number, other: number) => string>> = {
  digit: (text, at, other) => replaced(text, /\b\d\b/gu, at, () => `${other % 10}`),
  space: (text, at, other) =>
    replaced(text, /\b|(?=[;{}])|(?<=[;{}])/gu, at, () => (other % 2 ? " " : "\n")),
  note: (text, at) => replaced(text, /(?<=[;{}])/gu, at, () => " /* x */ "),
  letter: (text, at, other) => replaced(text, /\b[A-Z]\b/gu, at, () => "XYZ"[other % 3] ?? "X"),
  add: (text, at, other) =>
    withLine(text, at, (lines, line) => lines.splice(line, 0, LINES[other % LINES.length] ?? "")),
  twin: (text, at) =>
    withLine(text, at, (lines, line) =>
      lines.splice(line, 0, (lines[line] ?? "").replaceAll(/\b[A-Z](?: @ \w+)?;/gu, "TWIN;")),
    ),
  drop: (text, at) => withLine(text, at, (lines, line) => lines.splice(line, 1)),
  move: (text, at, other) =>
    withLine(text, at, (lines, line) => {
      const moving = lines.splice(line, 1);
      lines.splice(2 + (other % (lines.length - 4)), 0, ...moving);
    }),
  any: (text, at, other) => {
    const from = at % text.length;
    return text.slice(0, from) + (";}x{"[other % 5] ?? "") + text.slice(from + (other % 3));
  },
};

const steps = array(
  record({ step: constantFrom(...Object.keys(STEPS)), at: nat(), other: nat() }),
  { minLength: 6, maxLength: 14 },
);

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
  const answer = reader.answer({ map: undefined, bases: [], partial: false, ...text });
  if (!("shown" in answer)) return { issues: [], shown: undefined };
  return { issues: answer.issues, shown: answer.shown && meaningOf(answer.shown.columns) };
}

test("changes give the same answer as the whole text, also with rows of the last map", () => {
  let maps = 0;
  const checked = assert(
    property(steps, (all) => {
      const reader = startReader();
      expect(answerOf(reader, { text: START }).shown).toBeDefined();
      let [text, sent] = [START, START];
      for (const { step, at, other } of all) {
        const next = STEPS[step]?.(text, at, other) ?? text;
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
