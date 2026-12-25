import { array, constantFrom, nat, record } from "fast-check";

export const START = `property note { type = string; component = reg | field; };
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
  reg { field {} a[4]; field {} b[2]; field {} c; } H @ 0x280;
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
  share: (text, at, other) =>
    replaced(text, /\breg \{.*\}(?= [A-Z]\b)/gu, at, () => (other % 2 ? "inner_t" : "shared_t")),
  loose: (text, at) => replaced(text, / @ \w+/gu, at, () => ""),
  any: (text, at, other) => {
    const from = at % text.length;
    return text.slice(0, from) + (";}x{"[other % 5] ?? "") + text.slice(from + (other % 3));
  },
};

export interface Step {
  readonly step: string;
  readonly at: number;
  readonly other: number;
}

export function stepped(text: string, { step, at, other }: Step) {
  return STEPS[step]?.(text, at, other) ?? text;
}

/** From `least` to `most` steps, each at a place of its own. */
export function steps(least: number, most: number) {
  return array(record({ step: constantFrom(...Object.keys(STEPS)), at: nat(), other: nat() }), {
    minLength: least,
    maxLength: most,
  });
}
