import { describe, expect, test } from "bun:test";
import { array, assert, constantFrom, nat, property, record } from "fast-check";
import { nodesOf, sheetOf } from "../../../tests/support/sheet.ts";
import type { Change } from "#features/documents";
import { startReader } from "./reader.ts";
import { addressParts, type Sheet } from "./sheet.ts";

const REG = "reg { field { sw = rw; hw = r; } value[8] = 0x5; }";

const NOTHING = { map: undefined, bases: [], partial: false };

function read(text: string) {
  return readWith(startReader(), { text });
}

function readWith(
  { answer }: ReturnType<typeof startReader>,
  request: { readonly text: string } | { readonly changes: readonly Change[] },
) {
  const reading = answer({ ...NOTHING, ...request });
  if (!("shown" in reading)) return { columns: undefined, issues: [] };
  return { columns: reading.shown?.columns, issues: reading.issues };
}

function list(sheet: Sheet) {
  return nodesOf(sheet).map((node) => ({
    name: sheet.name(node),
    address: addressParts(sheet.address(node)).join(""),
    count: sheet.count(node),
  }));
}

test("changes give the same answer as the whole text", () => {
  const start = `addrmap top {\n  ${REG} A;\n  ${REG} B @ 0x10;\n};\n`;
  const piece = constantFrom(";", "}", " ", "x", `${REG} C;`, "// note\n", "");
  const change = record({ at: nat(), length: nat(3), insert: piece });
  return assert(
    property(array(change, { minLength: 1, maxLength: 6 }), (all) => {
      const reader = startReader();
      readWith(reader, { text: start });
      let text = start;
      for (const { at, length, insert } of all) {
        const from = at % (text.length + 1);
        const to = Math.min(text.length, from + length);
        text = text.slice(0, from) + insert + text.slice(to);
        const answer = readWith(reader, { changes: [{ from, to, insert }] });
        expect(answer).toEqual(read(text));
      }
    }),
    { numRuns: 40 },
  );
});

describe("the errors", () => {
  test("a missing symbol is where it belongs, and its repair makes the text valid", () => {
    const text = `addrmap top {\n  ${REG} A // first\n  ${REG} B;\n};\n`;
    const { issues, columns } = read(text);
    expect(columns).toBeUndefined();
    expect(issues).toHaveLength(1);
    const [issue] = issues;
    expect(issue?.message).toBe("Missing ;");
    expect(issue?.from).toBe(text.indexOf(" // first"));
    const { at = 0, insert = "" } = issue?.repair ?? {};
    expect(read(text.slice(0, at) + insert + text.slice(at)).issues).toEqual([]);
  });

  test("an error without a sure repair has none", () => {
    const { issues } = read(`addrmap top {\n  ${REG.replace("sw", "sv")} A;\n};\n`);
    expect(issues.map(({ message, repair }) => ({ message, repair }))).toEqual([
      { message: "Unknown property 'sv'", repair: undefined },
    ]);
  });

  test("a map with errors comes only if the page has no other", async () => {
    const text = `addrmap top {\n  ${REG} A;\n  bogus = 1;\n};\n`;
    expect(read(text).columns).toBeUndefined();
    expect(list(await sheetOf(text)).map(({ name }) => name)).toEqual(["A"]);
  });
});

test.each(["", " \n", "// only a note", "/* one\n two */\n"])(
  "%j has no registers and no error",
  (text) => {
    const { columns, issues } = read(text);
    expect(columns?.kind).toHaveLength(0);
    expect(issues).toEqual([]);
  },
);

test("the map has the registers with their addresses, arrays and fields", async () => {
  const sheet = await sheetOf(`addrmap top {
  ${REG} LONE @ 0x20210000;
  regfile { ${REG} CTRL; ${REG} STATUS; } channel[8] @ 0x20210100 += 0x20;
  ${REG} BUFFER[4] @ 0x20210400;
};
`);
  expect(list(sheet)).toEqual([
    { name: "LONE", address: "0x2021_0000", count: 1 },
    { name: "channel", address: "0x2021_0100", count: 8 },
    { name: "CTRL", address: "0x2021_0100", count: 1 },
    { name: "STATUS", address: "0x2021_0104", count: 1 },
    { name: "BUFFER", address: "0x2021_0400", count: 4 },
  ]);
  expect(sheet.stride(1)).toBe(0x20n);
  expect(sheet.fields(0)).toMatchObject([
    { name: "value", msb: 7, lsb: 0, software: "rw", hardware: "r", reset: 5n },
  ]);
});
