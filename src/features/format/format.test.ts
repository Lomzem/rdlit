import { expect, test } from "bun:test";
import { startEngine, type Engine } from "./engine.ts";
import { format } from "./format.ts";
import type { Change } from "./layout.ts";
import type { Range } from "./touched.ts";

const module = await WebAssembly.compile(
  await Bun.file(`${import.meta.dir}/engine/engine.wasm`).arrayBuffer(),
);

function applied(text: string, changes: readonly Change[]) {
  return changes.reduce(
    (result, { from, to, insert }) => result.slice(0, from) + insert + result.slice(to),
    text,
  );
}

/** The new text, or the reason why there is none. */
function formatted(text: string, ranges?: readonly Range[]) {
  const answer = format(startEngine(module), text, ranges);
  return typeof answer === "string" ? answer : applied(text, answer);
}

/** Formats a text whose edited parts are in «quotes». */
function touched(marked: string) {
  const ranges: Range[] = [];
  let text = "";
  for (const [index, part] of marked.split(/[«»]/u).entries()) {
    if (index % 2 === 1) ranges.push({ from: text.length, to: text.length + part.length });
    text += part;
  }
  return formatted(text, ranges);
}

test.each([
  ["LF", "reg {\nfield {} a;\n} r;\n", "reg {\n    field {} a;\n} r;\n"],
  ["CRLF", "reg {\r\nfield {} a;\r\n} r;\r\n", "reg {\r\n    field {} a;\r\n} r;\r\n"],
  ["CR", "reg {\rfield {} a; // a\r} r;\r", "reg {\r    field {} a; // a\r} r;\r"],
  ["mixed endings", "reg {\r\nfield {} a;\n} r;\r\n", "reg {\r\n    field {} a;\n} r;\r\n"],
  [
    "a new line takes the ending before it",
    "reg {\r\nfield {} a;\nfield {} b; } r;\r\n",
    "reg {\r\n    field {} a;\n    field {} b;\n} r;\r\n",
  ],
  [
    "an ending in a comment",
    "reg\r\n{ /* a\nb */ field {} a; } r;",
    "reg {\r\n    /* a\nb */ field {} a;\r\n} r;",
  ],
  ["no final newline", "reg  {} r;", "reg {} r;"],
  ["a strange blank after a comment", "reg {}  r; // a\u00A0\n", "reg {} r; // a\u00A0\n"],
  [
    "a strange blank after a macro line",
    "`define A 1\u00A0\nreg {}  r;\n",
    "`define A 1\u00A0\nreg {} r;\n",
  ],
  ["blanks after the last line", "reg {} r;\n\n  \n", "reg {} r;\n"],
  ["blanks without a final newline", "reg {} r;  ", "reg {} r;"],
  ["only blanks", " \r\n \r\n", "\r\n"],
  ["nothing", "", ""],
])("keeps %s", (_, text, expected) => {
  expect(formatted(text)).toBe(expected);
});

test.each([
  ["reg { field {} a; "],
  ["reg { field {} } r;; }"],
  ["addrmap top {\n`ifdef A\n reg {\n`else\n regfile {\n`endif\n} r; };"],
  ["reg {} <% print 'r' %>;"],
  ["\uFEFFreg {} r;"],
])("refuses a syntax error in %j", (text) => {
  expect(formatted(text)).toBe("syntax");
  expect(formatted(text, [{ from: 0, to: text.length }])).toBe("syntax");
});

test.each([
  ["a comment", "reg {} r; // a  b", "reg {} r; // a b"],
  ["a block comment", "/* a\n   b */", "/* a\n b */"],
  ["a string", 'name = "a  b";', 'name = "a b";'],
  ["an escape in a string", String.raw`name = "a \"  b";`, String.raw`name = "a \" b";`],
  ["a macro line", "`define A 1  + 2\n", "`define A 1 + 2\n"],
  ["a continued macro line", "`define A \\\n  1\n", "`define A \\\n 1\n"],
  ["Perl code", "<% print 'a  b' %>", "<% print 'a b' %>"],
  ["two words", "a b", "ab"],
  ["a sized number", "1 'b0", "1'b0"],
  ["a word in two", "reg_a", "reg _a"],
  ["code after a comment", "// a\nb", "// a b"],
  ["code after a macro line", "`undef A\nb", "`undef A b"],
  ["a lost token", "a; b;", "a;"],
  ["a new token", "a;", "a; b;"],
  ["a character that UTF-8 cannot hold", "// \uD800", "// \uFFFD"],
  ["an unclosed comment", "/* a  b", "/* a b"],
  ["an unclosed string", '"a  b', '"a b'],
  ["an unclosed string with a backslash", '"a  b\\', '"a b\\'],
  ["unclosed Perl code", "<% a  b", "<% a b"],
  ["a strange blank", "a \u00A0 b", "a \u2003 b"],
])("refuses an engine that changes %s", (_, text, result) => {
  const engine: Engine = () => ({ formatted: result });
  expect(format(engine, text)).toBe("unsafe");
});

const PAIRS = "/* // */ <% %> << >> <= >= == != && || ** ~& ~| ~^ ^~ :: -> += %= ``".split(" ");

test.each(PAIRS)("refuses an engine that joins or splits %s", (pair) => {
  const joined = `a ${pair} b`;
  const split = `a ${pair[0]} ${pair[1]} b`;
  expect(format(() => ({ formatted: joined }), split)).toBe("unsafe");
  expect(format(() => ({ formatted: split }), joined)).toBe("unsafe");
});

test("refuses touched lines that do not lead to the same whole text", () => {
  const text = "a  b\n  c\n";
  const engine: Engine = (source) => ({ formatted: source === text ? "a b\nc\n" : "a b\n c\n" });
  expect(format(engine, text, [{ from: 0, to: 1 }])).toBe("unsafe");
});

test.each([
  [
    "one line of a file with another indentation",
    "reg {\n  «field» {} a;\n  field {} b;\n} r;\n",
    "reg {\n    field {} a;\n  field {} b;\n} r;\n",
  ],
  [
    "a cursor position",
    "reg {\n  field {} a;\n  field {} b«»;\n} r;\n",
    "reg {\n  field {} a;\n    field {} b;\n} r;\n",
  ],
  [
    "a new line, without the line after it",
    "reg {\n«  field {} a;\n»  field {} b;\n} r;\n",
    "reg {\n    field {} a;\n  field {} b;\n} r;\n",
  ],
  [
    "CRLF lines",
    "reg {\r\n«  field {} a;\r\n»  field {} b;\r\n} r;\r\n",
    "reg {\r\n    field {} a;\r\n  field {} b;\r\n} r;\r\n",
  ],
  [
    "text after other characters",
    "// 😀 é\nreg {\n  field {} a;\n  «field» {} b;\n} r;\n",
    "// 😀 é\nreg {\n  field {} a;\n    field {} b;\n} r;\n",
  ],
  [
    "two places",
    "reg {\n  «f»ield {} a;\n  field {} b;\n  «f»ield {} c;\n} r;\n",
    "reg {\n    field {} a;\n  field {} b;\n    field {} c;\n} r;\n",
  ],
  ["a line that joins the next", "«reg»\n{\n  field {} a;\n} r;\n", "reg {\n  field {} a;\n} r;\n"],
  [
    "no blanks at the end of the line before",
    "reg {  \n  «field» {} a;  \n} r;\n",
    "reg {  \n    field {} a;\n} r;\n",
  ],
  [
    "no blank lines around it",
    "a_t a;\n\n\n«b»_t  b;\n\n\nc_t c;\n",
    "a_t a;\n\n\nb_t b;\n\n\nc_t c;\n",
  ],
  ["new blank lines", "a_t a;\n«\n\n»b_t b;\n", "a_t a;\n\nb_t b;\n"],
  [
    "a longer name in an aligned block",
    "addrmap a {\n    a_t a @ 0x0;\n    b_t «longest» @ 0x4;\n    c_t c @ 0x8;\n\n    d_t  d @ 0xC;\n};\n",
    "addrmap a {\n    a_t a       @ 0x0;\n    b_t longest @ 0x4;\n    c_t c       @ 0x8;\n\n    d_t  d @ 0xC;\n};\n",
  ],
  [
    "an aligned block with CRLF",
    "addrmap a {\r\n    a_t a @ 0x0;\r\n    b_t «longer» @ 0x4;\r\n    c_t c @ 0x8;\r\n};\r\n",
    "addrmap a {\r\n    a_t a      @ 0x0;\r\n    b_t longer @ 0x4;\r\n    c_t c      @ 0x8;\r\n};\r\n",
  ],
  [
    "no indentation next to an aligned block",
    "addrmap a {\n  a_t a @ 0x0;\n    b_t «longest» @ 0x4;\n    c_t c @ 0x8;\n};\n",
    "addrmap a {\n  a_t a @ 0x0;\n    b_t longest @ 0x4;\n    c_t c       @ 0x8;\n};\n",
  ],
  ["blank first lines", "«\n»\n  reg {} r;\n", "  reg {} r;\n"],
  ["the line after blank first lines", "\n\n  «reg» {} r;\n", "\n\nreg {} r;\n"],
  [
    "nothing where a whole line went",
    "reg {\n  field {} a;\n«»  field {} b;\n} r;\n",
    "reg {\n  field {} a;\n  field {} b;\n} r;\n",
  ],
  ["a blank first line with CRLF", "«\r\n»reg {} r;  \r\n", "reg {} r;  \r\n"],
  ["blank lines at the end", "reg {} r;\n«\n\n»", "reg {} r;\n"],
])("formats only what was touched: %s", (_, marked, expected) => {
  expect(touched(marked)).toBe(expected);
});

test.each([
  ["reversed", { from: 28, to: 7 }, "reg{\n    field {} a;\n    field {} b;\n}r; // é\n"],
  [
    "from before the text",
    { from: -9, to: 3 },
    "reg {\n  field  {} a;\n  field  {} b;\n}r; // é\n",
  ],
  [
    "to after the text",
    { from: 37, to: Infinity },
    "reg{\n  field  {} a;\n  field  {} b;\n} r; // é\n",
  ],
  ["both ways", { from: 999, to: -9 }, "reg {\n    field {} a;\n    field {} b;\n} r; // é\n"],
])("orders and clamps a range: %s", (_, range, expected) => {
  expect(formatted("reg{\n  field  {} a;\n  field  {} b;\n}r; // é\n", [range])).toBe(expected);
});

test.each([
  ["before the text", { from: -9, to: -1 }],
  ["after the text", { from: 50, to: 100 }],
])("touches nothing %s", (_, range) => {
  for (const text of ["reg{\n  field  {} a;\n}r;", "reg{\n  field  {} a;\n}r;\n"]) {
    expect(formatted(text, [range])).toBe(text);
  }
});

test("touches the last line with a caret at the end of the text", () => {
  expect(touched("reg{\n  field  {} a;\n}r;«»")).toBe("reg{\n  field  {} a;\n} r;");
});

test.each([
  [2, "reg {\n  field {\n    sw = rw;\n    /* a\n    b */\n  } a;\n} r;\n"],
  [
    8,
    "reg {\n        field {\n                sw = rw;\n                /* a\n    b */\n        } a;\n} r;\n",
  ],
])("indents with %i spaces, and leaves the lines of a comment", (indent, expected) => {
  const text = "reg {\nfield {\nsw=rw;\n/* a\n    b */\n} a;\n} r;\n";
  const answer = format(startEngine(module), text, undefined, indent);
  expect(typeof answer === "string" ? answer : applied(text, answer)).toBe(expected);
});
