import { describe, expect, test } from "bun:test";
import { Comparison } from "./comparison.ts";
import { startReader } from "./reader.ts";
import { Sheet } from "./sheet.ts";

/** Compares two texts as the page does. A partial map comes from a text with an error. */
function compared(before: string, after: string, partial = false) {
  const { answer } = startReader();
  const reading = answer({ text: after, number: 1, partial, map: undefined, bases: [] });
  const shown = "shown" in reading ? reading.shown : undefined;
  const base = answer({ base: 1, text: before, map: shown?.map, bases: [1] });
  if (!shown || !("base" in base) || !base.columns || !base.compared[0]) return undefined;
  const [older, current] = [new Sheet(base.columns), new Sheet(shown.columns)];
  return new Comparison(older, current, base.compared[0].comparison, { map: shown.map, base: 1 });
}

const MARKS = { breaking: "!", unknown: "?", ordinary: "" };

/** Lists what each row tells. */
function rowsOf(before: string, after: string) {
  const comparison = compared(before, after);
  if (!comparison) return undefined;
  return Array.from({ length: comparison.size }, (_, index) => {
    const row = comparison.row(index);
    const fieldOf = (from: number, to: number) => {
      if (to >= 0) return `.${comparison.after.field(row.after, to).name}`;
      return from >= 0 ? `.${comparison.before.field(row.before, from).name}` : "";
    };
    const differences = row.differences.map(
      ({ label, severity, old, now, before: from, after: to }) =>
        `${MARKS[severity]}${label}${fieldOf(from, to)} ${old} → ${now}`,
    );
    return [row.name, ...differences];
  });
}

function map(body: string) {
  return `property doc_group { type = string[]; component = reg | regfile; };
addrmap top {\n${body}\n};\n`;
}

const FIELD = "field { sw = rw; hw = r; }";
const FIELD_REG = `reg { ${FIELD} A; }`;
const FOLDER = `doc_group = '{"Port"};`;
const LINES = (text: string) => `reg { desc = "${text}"; ${FIELD} A; } R;`;
const INNER = `regfile { ${FIELD_REG} X; } inner[2] += 0x10;`;
const REG = `reg { ${FIELD} A[7:0] = 1; ${FIELD} B[15:8] = 0; }`;

test("only an identifier change renames a register", () => {
  const before = map(`${REG} OLD;`);
  const renamed = compared(before, map(`${REG} NEW;`));
  expect(renamed?.row(0)).toMatchObject({
    name: "NEW",
    differences: [{ label: "Identifier", old: "OLD", now: "NEW", isRename: true }],
  });
  const withName = before.replace("reg {", 'reg { name = "New title";');
  expect(compared(before, withName)?.row(0)).toMatchObject({
    name: "OLD",
    differences: [{ label: "Display name", now: "New title", isRename: false }],
  });
});

describe("the differences between two texts", () => {
  test.each([
    ["the same text", `${REG} R;`, `${REG} R;`, []],
    ["the line breaks of another system", LINES("a\r\nb"), LINES("a\nb"), []],
    [
      "another line break and another word",
      LINES("a\r\nb"),
      LINES("a\nc"),
      [["R", "Description a\r\nb → a\nc"]],
    ],
    [
      "the strictest severity of an access and its effect",
      `reg { field { sw = r; onread = rclr; } A; } R;`,
      `reg { field { sw = rw; onread = rset; } A; } R;`,
      [["R", "!SW.A rc → wrs"]],
    ],
    [
      "an address that only the new text leaves to systemrdl-compiler",
      `regfile { ${INNER} ${FIELD_REG} B @ 0x14; } F;`,
      `regfile { ${INNER} ${FIELD_REG} B; } F;`,
      [["F.B", "?≠ 0x0000_0014 → 0x0000_0020", "?≠ rejects 0x14, inner ends 0x20 → —"]],
    ],
    ["a comment", `${REG} R;`, `// note\n${REG} R;`, []],
    ["a reset", `${REG} R;`, `${REG.replace("= 1", "= 0x2F")} R;`, [["R", "Reset.A 0x1 → 0x2F"]]],
    [
      "a lost access and a moved field",
      `${REG} R;`,
      `${REG.replace("sw = rw", "sw = r").replace("[15:8]", "[16:9]")} R;`,
      [["R", "!SW.A rw → r", "!Bits.B 15:8 → 16:9"]],
    ],
    [
      "write-one-to-clear counts as one difference, however the text says it",
      `${REG} R;`,
      `${REG.replace("hw = r;", "hw = r; woclr;")} R;`,
      [["R", "!SW.A rw → w1c"]],
    ],
    [
      "a removed field, and the breaking change before the others",
      `${REG} R;`,
      `reg { ${FIELD} A[7:0] = 3; } R;`,
      [["R", "!Removed.B [15:8] → —", "Reset.A 0x1 → 0x3"]],
    ],
    [
      "breaking rows before the others, both in the order of the addresses",
      `${REG} R0 @ 0; ${REG} R1 @ 4; ${REG} R2 @ 8;`,
      `${REG.replace("= 1", "= 2")} R0 @ 0; ${REG} R1 @ 0x20; ${REG} R2 @ 0x30;`,
      [
        ["R1", "!Address 0x0000_0004 → 0x0000_0020"],
        ["R2", "!Address 0x0000_0008 → 0x0000_0030"],
        ["R0", "Reset.A 0x1 → 0x2"],
      ],
    ],
    [
      "a container that moved tells it for its registers",
      `regfile { ${REG} R0; ${REG} R1; } F @ 0;`,
      `regfile { ${REG} R0; ${REG.replace("= 1", "= 2")} R1; } F @ 0x100;`,
      [
        ["F", "!Address 0x0000_0000 → 0x0000_0100"],
        ["F.R1", "Reset.A 0x1 → 0x2"],
      ],
    ],
    [
      "a new container tells it for its registers",
      `${REG} R;`,
      `${REG} R; regfile { ${REG} R0; } F @ 0x100;`,
      [["F", "Added — → 0x0000_0100"]],
    ],
    [
      "a register that moved inside a container that moved",
      `regfile { ${REG} R0; ${REG} R1 @ 8; } F @ 0;`,
      `regfile { ${REG} R0; ${REG} R1 @ 0xC; } F @ 0x100;`,
      [
        ["F", "!Address 0x0000_0000 → 0x0000_0100"],
        ["F.R1", "!Address 0x0000_0008 → 0x0000_010C"],
      ],
    ],
    [
      "two registers with one name in two folders",
      `regfile { ${FOLDER} ${REG} R; } F; regfile { ${FOLDER} ${REG} R; } G;`,
      `regfile { ${FOLDER} ${REG.replace("= 1", "= 2")} R; } F; regfile { ${FOLDER} ${REG.replace("= 1", "= 3")} R; } G;`,
      [
        ["F.R", "Reset.A 0x1 → 0x2"],
        ["G.R", "Reset.A 0x1 → 0x3"],
      ],
    ],
    ["a signal", `${REG} R;`, `${REG} R; signal {} reset_n;`, [["reset_n", "Added — → reset_n"]]],
    [
      "a group on a register file reports its moved register",
      `regfile { ${REG} R0; } F @ 0;`,
      `regfile { doc_group = '{"Port"}; ${REG} R0; } F @ 0x100;`,
      [
        ["R0", "!Address 0x0000_0000 → 0x0000_0100"],
        ["F", "Group — → Port"],
      ],
    ],
  ])("%s", (_name, before, after, rows) => {
    expect(rowsOf(map(before), map(after))).toEqual(rows);
  });
});

const twin = (name: string) => `regfile { ${FOLDER} ${REG} R; } ${name};`;

test("each row has a key of its own", () => {
  const [before, after] = [`${twin("F")} ${twin("G")}`, `${REG} Z @ 0x100;`].map(map);
  const comparison = compared(before ?? "", after ?? "");
  const rows = Array.from({ length: comparison?.size ?? 0 }, (_, row) => row);
  expect(rows.length).toBeGreaterThan(1);
  expect(rows.map((row) => comparison?.find(comparison.key(row)))).toEqual(rows);
});

test("a register that lost its upper half shows the bits of both", () => {
  const wide = `reg { regwidth = 64; ${FIELD} A[7:0]; ${FIELD} B[63:32]; } R;`;
  const row = compared(map(wide), map(`reg { ${FIELD} A[7:0]; } R;`))?.row(0);
  expect(row?.width).toBe(64);
});

test("a map with an error can differ in more than the rows tell", () => {
  const text = map(`${REG} R;`);
  const broken = map(`${REG} R; reg { ${FIELD} A = nothing; } S;`);
  expect(compared(text, text, true)?.isPartial).toBe(false);
  expect(compared(text, broken, true)?.isPartial).toBe(true);
});
