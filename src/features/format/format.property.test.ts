import { expect, test } from "bun:test";
import * as fc from "fast-check";
import { startEngine } from "./engine.ts";
import { format } from "./format.ts";
import type { Change } from "./layout.ts";
import type { Range } from "./touched.ts";

const file = Bun.file(`${import.meta.dir}/engine/engine.wasm`);
const engine = startEngine(await WebAssembly.compile(await file.arrayBuffer()));
const RUNS = { numRuns: Number(process.env.RUNS ?? 300) };

const blank = fc.constantFrom("", " ", "  ", "\t", "       ");
const ending = fc.constantFrom("\n", "\r\n", "\r");
const word = fc.constantFrom("a", "status_t", "x1", "interrupt_enable", "\\reg");
const remark = fc.constantFrom("é  😀", "a  b;", "{ \" } '", "", "`define");
const value = fc.constantFrom(
  ["1"],
  ["8'hFF"],
  ["true"],
  ['"é  {😀\\" //"'],
  ['""'],
  ["`M"],
  ["(", "1", "+", "x", ")", "*", "2"],
);

const instance = fc
  .tuple(word, word, value)
  .map(([type, name, at]) => [type, name, "@", ...at, ";"]);
const property = fc.tuple(word, value).map(([name, set]) => [name, "=", ...set, ";"]);
const field = word.map((name) => `field { sw = rw ; } ${name} [ 7 : 0 ] = 0 ;`.split(" "));
const trivia = remark.chain((text) =>
  fc.constantFrom(
    [`// ${text}`.trimEnd()],
    [`/* ${text}\n  ${text} */`],
    [`\`define M(x) x  + \\\n   1 ${text}`.trimEnd()],
    ["`ifdef A", "`else", "`endif"],
  ),
);
const { body } = fc.letrec<{ body: string[] }>((tie) => ({
  body: fc
    .array(
      fc.oneof(
        { maxDepth: 3 },
        { weight: 3, arbitrary: instance },
        { weight: 2, arbitrary: property },
        { weight: 2, arbitrary: field },
        { weight: 2, arbitrary: trivia },
        {
          weight: 3,
          arbitrary: fc
            .tuple(fc.constantFrom("reg", "regfile", "addrmap"), tie("body"), word)
            .map(([kind, inner, name]) => [kind, "{", ...inner, "}", name, ";"]),
        },
      ),
      { maxLength: 5 },
    )
    .map((statements) => statements.flat()),
}));

function needsLineBreak(token: string) {
  return /^(?:\/\/|`(?:define|ifdef|else|endif))/u.test(token);
}

function needsBlank(left: string, right: string) {
  return /\w$/u.test(left) && /^[\w\\`]/u.test(right);
}

function layoutBetween(left: string, right: string) {
  const least = needsBlank(left, right) ? " " : "";
  const lineBreak =
    needsLineBreak(left) && right !== "" ? ending : fc.option(ending, { nil: least });
  return fc
    .tuple(blank, lineBreak, fc.option(ending, { nil: "", freq: 1 }), blank)
    .map((parts) => parts.join(""));
}

interface Source {
  readonly text: string;
  readonly tokens: readonly string[];
}

const source: fc.Arbitrary<Source> = body.chain((tokens) =>
  fc
    .tuple(...["", ...tokens].map((left, index) => layoutBetween(left, tokens[index] ?? "")))
    .map((layouts) => ({
      tokens,
      text: layouts.map((layout, index) => layout + (tokens[index] ?? "")).join(""),
    })),
);

function rangeIn(text: string): fc.Arbitrary<Range> {
  const offset = fc.nat({ max: text.length });
  return fc.tuple(offset, offset).map(([a, b]) => ({ from: Math.min(a, b), to: Math.max(a, b) }));
}

const edited = source.chain(({ text }) =>
  fc.record({ text: fc.constant(text), range: rangeIn(text) }),
);

function changesOf(text: string, ranges?: readonly Range[]) {
  const answer = format(engine, text, ranges);
  return typeof answer === "string" ? expect.unreachable(answer) : answer;
}

function applied(text: string, changes: readonly Change[]) {
  return changes.reduce(
    (result, { from, to, insert }) => result.slice(0, from) + insert + result.slice(to),
    text,
  );
}

function formatted(text: string, ranges?: readonly Range[]) {
  return applied(text, changesOf(text, ranges));
}

/** The layout before each token and at the end. Fails if a token changed or is missing. */
function layoutsAround(text: string, tokens: readonly string[]) {
  const layouts: string[] = [];
  let at = 0;
  for (const token of [...tokens, ""]) {
    const start = at;
    while (/[ \t\r\n]/u.test(text[at] ?? "")) at += 1;
    layouts.push(text.slice(start, at));
    expect(text.slice(at, at + token.length)).toBe(token);
    at += token.length;
  }
  expect(at).toBe(text.length);
  return layouts;
}

function endingsOf(layout: string) {
  return layout.match(/\r\n?|\n/gu) ?? [];
}

test("formatting keeps every token, and what separates two of them", () =>
  fc.assert(
    fc.property(source, ({ text, tokens }) => {
      const layouts = layoutsAround(formatted(text), tokens);
      for (const [index, layout] of layouts.entries()) {
        const [left = "", right = ""] = [tokens[index - 1], tokens[index]];
        if (needsBlank(left, right)) expect(layout).not.toBe("");
        if (needsLineBreak(left) && right !== "") expect(endingsOf(layout)).not.toEqual([]);
      }
    }),
    RUNS,
  ));

test("formatting keeps the line endings and the presence of a final one", () =>
  fc.assert(
    fc.property(source, ({ text, tokens }) => {
      const before = layoutsAround(text, tokens);
      const after = layoutsAround(formatted(text), tokens);
      for (const [index, layout] of before.entries()) {
        const [old, kept] = [endingsOf(layout), endingsOf(after[index] ?? "")];
        if (old.length > 0) expect(old.slice(0, kept.length)).toEqual(kept.slice(0, old.length));
      }
      expect(endingsOf(after.at(-1) ?? "").length).toBe(
        Math.min(1, endingsOf(before.at(-1) ?? "").length),
      );
    }),
    RUNS,
  ));

test("a formatted text needs no more changes", () =>
  fc.assert(
    fc.property(source, ({ text }) => {
      expect(changesOf(formatted(text))).toEqual([]);
    }),
    RUNS,
  ));

test("each change has its place in the text that came in", () =>
  fc.assert(
    fc.property(edited, ({ text, range }) => {
      for (const changes of [changesOf(text), changesOf(text, [range])]) {
        const inPlace = changes.toReversed();
        const pieces = inPlace.map(({ from, insert }, index) => {
          const start = inPlace[index - 1]?.to ?? 0;
          expect(from).toBeGreaterThanOrEqual(start);
          return text.slice(start, from) + insert;
        });
        expect(pieces.join("") + text.slice(inPlace.at(-1)?.to ?? 0)).toBe(applied(text, changes));
      }
    }),
    RUNS,
  ));

/** Splits a text after the same number of characters that are not layout. */
function splitAtInk(text: string, ink: number) {
  let [at, seen] = [0, 0];
  while (seen < ink) {
    if (!/[ \t\r\n]/u.test(text[at] ?? "")) seen += 1;
    at += 1;
  }
  return [text.slice(0, at), text.slice(at)] as const;
}

function inkIn(text: string) {
  return text.replaceAll(/[ \t\r\n]/gu, "").length;
}

function withoutColumns(text: string) {
  return text.replaceAll(/(?<=[^ \t\r\n]) +(?=[^ \t\r\n])/gu, " ");
}

/** The blanks at the end of the line before a layout, and the indentation after it. */
function edgesOf(layout: string) {
  return { end: /^[ \t]*/u.exec(layout)?.[0], indent: /[ \t]*$/u.exec(layout)?.[0] };
}

test("lines that were not touched change only their columns", () =>
  fc.assert(
    fc.property(edited, ({ text, range }) => {
      const result = formatted(text, [range]);
      const lines = text.split(/(?<=\n|\r(?!\n))/u);
      let start = 0;
      const outside = { before: "", after: "" };
      for (const line of lines) {
        const end = start + line.length;
        if (range.from === range.to && range.from === start) {
          expect(result).toBe(text);
          return;
        }
        if (end <= range.from && end < text.length) outside.before += line;
        if (start >= Math.max(range.to, range.from + 1)) outside.after += line;
        start = end;
      }

      const inkBefore = inkIn(outside.before);
      const [before, rest] = splitAtInk(result, inkBefore);
      expect(withoutColumns(before)).toBe(withoutColumns(outside.before.trimEnd()));
      const below = /^[ \t\r\n]*/u.exec(rest)?.[0] ?? "";
      if (inkBefore > 0 && endingsOf(below).length > 0) {
        const [, layout] = splitAtInk(outside.before, inkBefore);
        expect(edgesOf(below).end).toBe(edgesOf(layout).end);
      }

      if (outside.after === "") return;
      const inkUntilAfter = inkIn(text) - inkIn(outside.after);
      const [, after] = splitAtInk(result, inkUntilAfter);
      expect(withoutColumns(after.trimStart())).toBe(withoutColumns(outside.after.trimStart()));
      const above = /^[ \t\r\n]*/u.exec(after)?.[0] ?? "";
      if (inkUntilAfter === 0 || endingsOf(above).length > 0) {
        const layout = /^[ \t\r\n]*/u.exec(outside.after)?.[0] ?? "";
        expect(edgesOf(above).indent).toBe(edgesOf(layout).indent);
      }
    }),
    RUNS,
  ));

test("touching all lines formats all", () =>
  fc.assert(
    fc.property(source, ({ text }) => {
      expect(formatted(text, [{ from: 0, to: text.length }])).toBe(formatted(text));
    }),
    RUNS,
  ));

test("another indentation changes only the starts of lines, by its share", () =>
  fc.assert(
    fc.property(source, fc.constantFrom(2, 8), ({ text, tokens }, indent) => {
      const answer = format(engine, text, undefined, indent);
      const result =
        typeof answer === "string" ? expect.unreachable(answer) : applied(text, answer);
      const usual = layoutsAround(formatted(text), tokens);
      const scaled = usual.map((layout) => {
        const [blanks = ""] = /(?<=[\r\n]) +$/u.exec(layout) ?? [];
        return (
          layout.slice(0, layout.length - blanks.length) + " ".repeat((blanks.length / 4) * indent)
        );
      });
      expect(layoutsAround(result, tokens)).toEqual(scaled);
      expect(formatted(result)).toBe(formatted(text));
    }),
    RUNS,
  ));

test("a broken text is refused, or changes only in its layout", () => {
  const anything = fc.oneof(
    source
      .chain(({ tokens }) => fc.shuffledSubarray([...tokens]))
      .map((tokens) => tokens.join(" ")),
    fc.string({
      unit: fc.constantFrom(
        "{",
        "}",
        ";",
        "=",
        "/",
        "*",
        '"',
        "\\",
        "`",
        "'",
        "<%",
        "%>",
        "@",
        "a",
        "1",
        " ",
        "\t",
        "\r",
        "\n",
        "\u00A0",
        "é",
        "\uD83D",
      ),
    }),
    fc.string({ unit: "binary" }),
  );
  return fc.assert(
    fc.property(anything, (text) => {
      const answer = format(engine, text);
      if (typeof answer === "string") return;
      const result = applied(text, answer);
      expect(result.replaceAll(/[ \t\r\n]/gu, "")).toBe(text.replaceAll(/[ \t\r\n]/gu, ""));
      expect(changesOf(result)).toEqual([]);
    }),
    { numRuns: 3 * RUNS.numRuns },
  );
});

test("a brace too many or too few is a syntax error", () =>
  fc.assert(
    fc.property(source, fc.constantFrom("{", "}"), ({ text }, brace) => {
      expect(format(engine, `${text}\n${brace}`)).toBe("syntax");
    }),
    RUNS,
  ));
