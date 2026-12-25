import { describe, expect, test } from "bun:test";
import { nodesOf, sheetOf } from "../../../tests/support/sheet.ts";
import { startReader } from "./reader.ts";
import { addressParts, type Sheet } from "./sheet.ts";

const REG = "reg { field { sw = rw; hw = r; } value[8] = 0x5; }";

function read(text: string) {
  const reading = startReader().answer({
    map: undefined,
    bases: [],
    number: 1,
    partial: false,
    text,
  });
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

test("the loaded text is a base without a second reading, and with the same answer", () => {
  const field = "field { sw = rw; hw = r; }";
  const register = (_: unknown, i: number) => `reg { ${field} A[7:0] = 1; } R${i} @ ${i * 4};\n`;
  const text = `addrmap top {\n${Array.from({ length: 600 }, register).join("")}};\n`;
  const at = text.indexOf("= 1") + 2;
  const change = { from: at, to: at + 1, insert: "2" };
  const changed = `${text.slice(0, at)}2${text.slice(at + 1)}`;
  const later = { number: 2, partial: false, map: 1, bases: [] };

  /** Asks for the loaded text as a base, after an edit or in a Worker that got only the new text. */
  function asked(isLoaded: boolean) {
    const { answer } = startReader();
    if (isLoaded) answer({ text, number: 1, partial: false, map: undefined, bases: [] });
    answer({ ...later, ...(isLoaded ? { changes: [change] } : { text: changed }) });
    const start = process.cpuUsage();
    const result = answer({ base: 1, text, map: 2, bases: [1] });
    // Other tests run at the same time, so the clock tells more than what this work needs.
    const time = process.cpuUsage(start).user;
    return { time, compared: "base" in result ? result.compared : undefined };
  }

  const runs = Array.from({ length: 4 }, () => [asked(true), asked(false)] as const);
  const [kept, again] = [0, 1].map((one) => Math.min(...runs.map((run) => run[one]?.time ?? 0)));
  expect(runs[0]?.[0].compared?.[0]?.comparison.rowAfter).toHaveLength(1);
  expect(runs[0]?.[0].compared).toEqual(runs[0]?.[1].compared);
  expect((kept ?? 0) * 2).toBeLessThan(again ?? 0);
});
