import { describe, expect, test } from "bun:test";
import { EditQueue } from "./edit-queue.ts";
import { edited } from "../../../tests/support/edited.ts";
import { enumEdit } from "../../../tests/support/enums.ts";
import type { EnumContent } from "./edits.ts";
import type { FieldEnums } from "./field-enums.ts";
import type { Sheet } from "./sheet.ts";

const F = "field { sw = rw; hw = r; }";

function fieldIn(sheet: Sheet, path: string) {
  const [name = "", ...around] = path.split(".").toReversed();
  const node = sheet.nodeAt(around.toReversed().join("."));
  return { node, field: sheet.fields(node).findIndex((one) => one.name === name) };
}

/** The text after a new enum, or after a change of the one that the field has. */
function withEnum(text: string, path: string, to: EnumContent, isNew = false) {
  return edited(text, async (sheet, declared, enumsOf) => {
    const field = fieldIn(sheet, path);
    const enums = isNew ? undefined : await enumsOf(field);
    return [enumEdit(sheet, declared, { field, to, enums })];
  });
}

/** What the page knows about the enums of these fields. */
async function enumsIn(text: string, ...paths: readonly string[]) {
  const known: FieldEnums[] = [];
  await edited(text, async (sheet, _, enumsOf) => {
    for (const path of paths) known.push(await enumsOf(fieldIn(sheet, path)));
    return [];
  });
  return known;
}

async function choicesIn(text: string, ...paths: readonly string[]) {
  return (await enumsIn(text, ...paths)).map(({ choices }) => choices);
}

function crlf(text: string) {
  return text.replaceAll("\n", "\r\n");
}

const MODE: EnumContent = {
  name: "mode_e",
  members: [
    { name: "off", value: 0n },
    { name: "on", value: 1n },
  ],
};

describe("a new enum stands before the register, and one step of undo takes it back", () => {
  test.each<[string, string, string, string]>([
    [
      "a field in a register",
      `addrmap top {
  reg { ${F} G; } B;

  // Starts the clock
  // and stops it
  reg {
    ${F} F;
  } A;
};
`,
      "A.F",
      `addrmap top {
  reg { ${F} G; } B;

  enum mode_e {
    off = 0x0;
    on = 0x1;
  };
  // Starts the clock
  // and stops it
  reg {
    field { sw = rw; hw = r; encode = mode_e; } F;
  } A;
};
`,
    ],
    [
      "a shared type of a register",
      `reg r_t {
\t${F} F;
};
addrmap top { r_t A; r_t B; };
`,
      "B.F",
      `enum mode_e {
\toff = 0x0;
\ton = 0x1;
};
reg r_t {
\tfield { sw = rw; hw = r; encode = mode_e; } F;
};
addrmap top { r_t A; r_t B; };
`,
    ],
    [
      "a shared type of a field",
      `field f_t { sw = rw; }; // both\naddrmap top { reg { f_t F; f_t G; } A; };\n`,
      "A.G",
      `enum mode_e {\n  off = 0x0;\n  on = 0x1;\n};\nfield f_t { sw = rw; encode = mode_e; }; // both\naddrmap top { reg { f_t F; f_t G; } A; };\n`,
    ],
    [
      "a licence above the first type",
      `/* Copyright 2026, all rights reserved */\n// Two of them\nreg r_t {\n  ${F} F;\n};\naddrmap top { r_t A; r_t B; };\n`,
      "A.F",
      `/* Copyright 2026, all rights reserved */\nenum mode_e {\n  off = 0x0;\n  on = 0x1;\n};\n// Two of them\nreg r_t {\n  field { sw = rw; hw = r; encode = mode_e; } F;\n};\naddrmap top { r_t A; r_t B; };\n`,
    ],
    [
      "a licence in line comments",
      `// SPDX-License-Identifier: MIT\n// The chip\nreg r_t {\n  ${F} F;\n};\naddrmap top { r_t A; };\n`,
      "A.F",
      `// SPDX-License-Identifier: MIT\n// The chip\nenum mode_e {\n  off = 0x0;\n  on = 0x1;\n};\nreg r_t {\n  field { sw = rw; hw = r; encode = mode_e; } F;\n};\naddrmap top { r_t A; };\n`,
    ],
    [
      "a text in one line",
      `addrmap top { reg { ${F} F; } A; };`,
      "A.F",
      `addrmap top { enum mode_e { off = 0x0; on = 0x1; }; reg { field { sw = rw; hw = r; encode = mode_e; } F; } A; };`,
    ],
    [
      "an enum from outside, which stays for the others",
      `addrmap top {
  enum old_e { a = 0; };
  reg r_t { ${F} F; };
  r_t A; r_t B;
  A.F->encode = old_e;
};
`,
      "A.F",
      `addrmap top {
  enum old_e { a = 0; };
  reg r_t { ${F} F; };
  r_t A; r_t B;
  enum mode_e {
    off = 0x0;
    on = 0x1;
  };
  A.F->encode = mode_e;
};
`,
    ],
  ])("%s", async (_name, before, path, after) => {
    const result = await withEnum(crlf(before), path, MODE, true);
    expect(result).toMatchObject({ refusal: "", text: crlf(after), undone: crlf(before) });
  });
});

const TEXT = `enum mode_e {
  off = 0; // quiet
  on { desc = "runs"; };
  test = 2'd3; // last
};
addrmap top {
  reg { field { encode = mode_e; } F[2] = mode_e::on; field { encode = mode_e; } G[4]; } A;
};
`;

describe("a change of an enum writes only what differs", () => {
  test.each<[string, EnumContent["members"], (text: string) => string]>([
    [
      "names, also where the text uses them",
      [
        { name: "off", value: 0n, was: "off" },
        { name: "run", value: 1n, was: "on" },
        { name: "test", value: 3n, was: "test" },
      ],
      (text) => text.replace("  on {", "  run {").replace("::on", "::run"),
    ],
    [
      "a value, and the one that counts on from it stays",
      [
        { name: "off", value: 2n, was: "off" },
        { name: "on", value: 1n, was: "on" },
        { name: "test", value: 3n, was: "test" },
      ],
      (text) => text.replace("off = 0", "off = 2").replace("on {", "on = 0x1 {"),
    ],
    [
      "one gone and two new",
      [
        { name: "on", value: 1n, was: "on" },
        { name: "test", value: 3n, was: "test" },
        { name: "slow", value: 0n },
        { name: "fast", value: 2n },
      ],
      (text) =>
        text
          .replace("off = 0; // quiet", "// quiet")
          .replace("on {", "on = 0x1 {")
          .replace("// last", "// last\n  slow = 0x0;\n  fast = 0x2;"),
    ],
  ])("%s", async (_name, members, change) => {
    const result = await withEnum(crlf(TEXT), "A.F", { name: "mode_e", members });
    const text = crlf(change(TEXT));
    expect(result).toMatchObject({ refusal: "", text, undone: crlf(TEXT) });
  });

  test("a new name goes to all fields with the enum", async () => {
    const same = [
      { name: "off", value: 0n, was: "off" },
      { name: "on", value: 1n, was: "on" },
      { name: "test", value: 3n, was: "test" },
    ];
    const result = await withEnum(TEXT, "A.G", { name: "state_e", members: same });
    expect(result).toMatchObject({ refusal: "", text: TEXT.replaceAll("mode_e", "state_e") });
  });
});

test("a refusal names what is wrong, and the text stays", async () => {
  const members = [
    { name: "off", value: 0n, was: "off" },
    { name: "test", value: 3n, was: "test" },
  ];
  const wide = [...MODE.members, { name: "most", value: 9n }];
  const refusals = await Promise.all([
    withEnum(TEXT, "A.F", { name: "mode_e", members }),
    withEnum(TEXT, "A.F", { name: "wide_e", members: wide }, true),
    withEnum(TEXT, "A.F", MODE, true),
  ]);
  expect(refusals.map(({ refusal }) => refusal)).toEqual([
    "Used by F",
    "Enum too wide",
    "Name in use",
  ]);
  expect(refusals.every(({ text }) => text === TEXT)).toBe(true);
});

function modes(off: bigint, on: bigint): EnumContent {
  const members = [
    { name: "off", value: off, was: "off" },
    { name: "on", value: on, was: "on" },
  ];
  return { name: "mode_e", members };
}

test("the page tells the resets that a new value changes, and the rest is refused by name", async () => {
  const text = `enum mode_e { off = 0; on = 1; };
addrmap top {
  reg { field { encode = mode_e; } F[2] = mode_e::on; } A;
  reg { field {} G[2] = mode_e::off; field {} H[3] = mode_e::on + 1; } B;
};
`;
  const { refusal, before, after } = await withEnum(text, "A.F", modes(3n, 2n));
  expect(refusal).toBe("");
  const resets = ["A", "B"].map((name) =>
    after?.fields(after.nodeAt(name)).map((one) => one.reset),
  );
  expect(resets).toEqual([[2n], [3n, 3n]]);
  const field = fieldIn(before, "A.F");
  const from = { name: "mode_e", members: before.members(field.node, field.field) };
  const [enums] = await enumsIn(text, "A.F");
  const told = enums?.resetsWith(from, modes(3n, 1n));
  expect(told?.map((one) => before.nameOf(one))).toEqual(["G"]);
});

test.each<[string, Partial<{ uses: string[]; resets: string[] }>, string]>([
  ["all is told", {}, ""],
  ["one use is not told", { uses: ["A.F"] }, "Also changes E"],
  ["one reset is not told", { resets: ["A.F"] }, "Also resets G"],
  ["no reset is told", { resets: [] }, "Also resets F"],
  ["a use that stays", { uses: ["A.F", "B.E", "B.G"] }, "G stays"],
  ["a reset that stays", { resets: ["A.F", "B.G", "B.E"] }, "E stays"],
])("the Worker compares the map with what the page tells: %s", async (_name, told, refusal) => {
  const text = `enum mode_e { off = 0; on = 1; };
addrmap top {
  reg { field { encode = mode_e; } F[2] = mode_e::on; } A;
  reg { field { encode = mode_e; } E[2] = 0; field {} G[2] = mode_e::on; } B;
};
`;
  const result = await edited(text, async (sheet, declared, enumsOf) => {
    const field = fieldIn(sheet, "A.F");
    const enums = await enumsOf(field);
    const right = enumEdit(sheet, declared, { field, to: modes(0n, 2n), enums });
    return [{ ...right, told: { ...right.told, ...told } }];
  });
  expect(result.refusal).toBe(refusal);
});

test("a field with an assignment from outside can have the enums before that assignment", async () => {
  const text = `enum a_e { x = 0; };
reg r_t { enum in_e { y = 0; }; ${F} F; };
addrmap top { r_t A; r_t B; enum late_e { z = 0; }; A.F->encode = a_e; };
`;
  expect(await choicesIn(text, "A.F", "B.F")).toEqual([
    ["a_e", "late_e"],
    ["a_e", "in_e"],
  ]);
});

test("a field can have the enums before it in its scope, and an inner one hides an outer one", async () => {
  const text = `enum a_e { x = 0; };
addrmap top {
  // enum gone_e { z = 0; }; }
  reg { desc = "} enum text_e {"; enum a_e { y = 0; }; enum /* { */ in_e { y = 0; }; field { encode = a_e; } F; } A;
  reg { field { encode = a_e; } F; field { encode = a_e; } G; } B;
  enum late_e { z = 0; };
  reg { ${F} F; } C;
};
`;
  const enums = await enumsIn(text, "A.F", "B.F", "C.F");
  expect(enums.map(({ choices }) => choices)).toEqual([
    ["a_e", "in_e"],
    ["a_e"],
    ["a_e", "late_e"],
  ]);
  expect(enums.map(({ uses }) => uses.length)).toEqual([1, 2, 1]);
});

test.each<[string, string, readonly string[]]>([
  ["a part that does not count", "\n`ifdef NO\nenum gone_e { z = 0; };\n`endif\n", ["a_e"]],
  ["a bracket that does not count", "enum b_e { y = 0; };\n`ifdef NO\n}\n`endif\n", ["a_e", "b_e"]],
  ["a name from a macro", "\n`define E b_e\nenum `E { y = 0; };", ["a_e", "b_e"]],
])("a field can have the enums that the text has after %s", async (_name, part, choices) => {
  const text = `enum a_e { x = 0; };
addrmap top { ${part} reg { ${F} F; } A; };
`;
  expect(await choicesIn(text, "A.F")).toEqual([choices]);
});

test("a field can have only an enum that fits in each use of its type", async () => {
  const text = `enum one_e { x = 1; };
enum two_e { x = 2; };
enum nine_e { x = 9; };
reg r_t #(longint unsigned W = 2) { ${F} F[W]; };
addrmap top { r_t A; r_t #(.W(4)) B; reg { ${F} F[4]; ${F} G; } C; };
`;
  expect(await choicesIn(text, "B.F", "C.F", "C.G")).toEqual([
    ["one_e", "two_e"],
    ["one_e", "two_e", "nine_e"],
    ["one_e"],
  ]);
});

test.each<[string, string, string]>([
  [
    "another property",
    "reg { field { sw = rw; counter; incrvalue = mode_e::on; } H[2] = 0; } C;",
    "Also changes H->incrvalue",
  ],
  [
    "another enum",
    "enum other_e { x = mode_e::on; }; reg { field { encode = other_e; } H[2]; } C;",
    "Also changes other_e",
  ],
  ["another enum that no field has", "enum other_e { x = mode_e::on; };", "Also changes other_e"],
  ["a reset from a parameter", "p_t #(.R(mode_e::on)) C;", "Also changes C"],
  [
    "a property of the user",
    "reg { user_p = mode_e::on; field {} H; } C;",
    "Also changes C->user_p",
  ],
  ["a parameter that nothing shows", "q_t #(.E(mode_e::on)) C;", "Also changes C"],
  ["the width of a field", "reg { field {} H[mode_e::on + 1]; } C;", "Also moves H"],
])("a new value cannot change %s silently", async (_name, body, refusal) => {
  const text = `enum mode_e { off = 0; on = 1; };
property user_p { type = mode_e; component = reg; };
reg q_t #(mode_e E = mode_e::off) { field {} P; };
reg p_t #(longint unsigned R = 0) { field {} P[2] = R; };
addrmap top {
  reg { field { encode = mode_e; } F[2] = mode_e::on; } A;
  ${body}
};
`;
  expect(await withEnum(text, "A.F", modes(0n, 2n))).toMatchObject({ refusal, text });
  // A new name changes no value.
  const renamed = [
    { name: "off", value: 0n, was: "off" },
    { name: "run", value: 1n, was: "on" },
  ];
  const result = await withEnum(text, "A.F", { name: "state_e", members: renamed });
  expect(result.refusal).toBe("");
});

test.each<[string, string, string]>([
  [
    "a type without a use",
    "reg un_t { field { encode = mode_e; } P[2] = mode_e::on; };",
    "Used by P",
  ],
  ["an enum without a use", "enum un_e { x = mode_e::on; };", "Used by un_e"],
  ["a register", "addrmap other { reg { field {} H[2] = mode_e::on; } C; };", "Used by H"],
  ["a comment", "// mode_e::on\n/* mode_e::on */", ""],
  [
    "another enum with that name",
    "reg un_t { enum mode_e { on = 3; }; field {} P[2] = mode_e::on; };",
    "",
  ],
])("a value goes only if the text does not name it: %s", async (_name, body, refusal) => {
  const text = `enum mode_e { off = 0; on = 1; };
${body}
addrmap top { reg { field { encode = mode_e; } F[2]; } A; };
`;
  const members = [{ name: "off", value: 0n, was: "off" }];
  expect((await withEnum(text, "A.F", { name: "mode_e", members })).refusal).toBe(refusal);
});

test("a default gives its enum to the fields behind it", async () => {
  const text = `enum mode_e { off = 0; on = 1; };
addrmap top { default encode = mode_e; reg r_t { field {} F[2]; }; r_t A; r_t B; };
`;
  const [enums] = await enumsIn(text, "A.F");
  const { refusal } = await withEnum(text, "A.F", modes(0n, 2n));
  expect(enums?.uses).toHaveLength(2);
  expect(refusal).toBe("");
});

test.each([
  ["\\`define E enum mode_e { off = 0; on = 1; };\n\\`E", "Not in source"],
  ["\\`define ON on = 1;\nenum mode_e { off = 0; \\`ON };", "Not in source"],
  ["enum \\mode_e { off = 0; \\on = 1; };", ""],
])("the form knows an enum with a macro or a backslash: %s", async (definition, refusal) => {
  const text = `${definition.replaceAll("\\`", "`")}
addrmap top { reg { field { encode = mode_e; } F[2] = mode_e::on; } A; };
`;
  expect((await withEnum(text, "A.F", modes(0n, 2n))).refusal).toBe(refusal);
});

test("an enum in the text can change also if a macro names it on the field", async () => {
  const text = `\`define E mode_e
enum mode_e { off = 0; on = 1; };
addrmap top { reg { field { encode = \`E; } F[2] = \`E::on; } A; };
`;
  const changed = await withEnum(text, "A.F", modes(0n, 2n));
  expect(changed).toMatchObject({ refusal: "", text: text.replace("on = 1", "on = 2") });
  const renamed = await withEnum(text, "A.F", {
    name: "mode_e",
    members: [
      { name: "off", value: 0n, was: "off" },
      { name: "run", value: 1n, was: "on" },
    ],
  });
  expect(renamed).toMatchObject({
    refusal: "",
    text: text.replace("on = 1", "run = 1").replace("::on", "::run"),
  });
});

test("a reference to the enum itself is not counted as a value with the same name", async () => {
  const text = `enum mode_e { mode_e = 0; on = 1; };
addrmap top { reg { field { encode = mode_e; } F[2] = mode_e::on; } A; };
`;
  const to: EnumContent = {
    name: "mode_e",
    members: [
      { name: "mode_e", value: 2n, was: "mode_e" },
      { name: "on", value: 1n, was: "on" },
    ],
  };
  const [enums] = await enumsIn(text, "A.F");
  const from = {
    name: "mode_e",
    members: [
      { name: "mode_e", value: 0n },
      { name: "on", value: 1n },
    ],
  };
  expect(enums?.resetsWith(from, to)).toEqual([]);
  expect(await withEnum(text, "A.F", to)).toMatchObject({
    refusal: "",
    text: text.replace("mode_e = 0", "mode_e = 2"),
  });
});

test("a macro expanding two fields with different enums finds each field's own enum", async () => {
  const text = `\`define PAIR field { encode = e1; } A[2]; field { encode = e2; } B[2];
enum e1 { a = 0; b = 1; };
enum e2 { x = 0; y = 1; };
addrmap top { reg { \`PAIR } R; };
`;
  const [enumsB] = await enumsIn(text, "R.B");
  expect(enumsB?.uses).toHaveLength(1);
  const changed = await withEnum(text, "R.B", {
    name: "e2",
    members: [
      { name: "x", value: 0n, was: "x" },
      { name: "y", value: 2n, was: "y" },
    ],
  });
  expect(changed).toMatchObject({ refusal: "", text: text.replace("y = 1", "y = 2") });
});

const SPEED = "enum speed_e { slow = 0; fast = 3; too_big = 4; };";
const FAST = { type: "speed_e", name: "fast", definition: { from: 5, to: 12 }, value: 3n };

test.each([
  ["a property", "field { reset = 3; } F[2];", ""],
  ["a shorthand", "field {} F[2] = 3;", ""],
  ["an override", "field {} F[2] = 0;", "A.F->reset = 3;"],
])("a reset in %s can bind a fitting member without an encoding", async (_, body, override) => {
  const text = `${SPEED} addrmap top { reg { ${body} } A; ${override} };`;
  const result = await edited(text, async (sheet, declared, enumsOf) => {
    const field = fieldIn(sheet, "A.F");
    const { resetChoices } = await enumsOf(field);
    expect(resetChoices).toEqual([{ ...FAST, name: "slow", value: 0n }, FAST]);
    return [{ kind: "reset", at: declared(field), value: FAST }];
  });
  expect(result).toMatchObject({
    refusal: "",
    text: text.replace(/= 3;(?=[^3]*$)/u, "= bit'(speed_e::fast);"),
    undone: text,
  });
  expect(result.after?.fields(0)[0]).toMatchObject({ reset: 3n, resetSource: "speed_e::fast" });
});

test("only an effective direct reset names an enum member in the map", async () => {
  const text = `${SPEED} addrmap top {
    reg {
      field { reset = speed_e /*mode*/ :: fast; } A[2];
      field {} B[2] = speed_e::fast + 0;
      field {} C[2] = speed_e::fast;
      field {} D[2] = 3;
      field {} E[2];
      field {} F[2] = 1'(speed_e::fast);
    } R;
    R.C->reset = 3;
    R.D->reset = speed_e::fast;
  };`;
  const { before } = await edited(text, () => []);
  expect(
    before.fields(0).map(({ name, reset, resetSource }) => [name, reset, resetSource]),
  ).toEqual([
    ["F", 1n, ""],
    ["E", undefined, ""],
    ["D", 3n, "speed_e::fast"],
    ["C", 3n, ""],
    ["B", 3n, ""],
    ["A", 3n, "speed_e::fast"],
  ]);
});

test("the Worker refuses a stale value or a shadowed member even when the number matches", async () => {
  const text = `${SPEED} field f_t {}; addrmap top {
    ${SPEED} reg { f_t F[2] = 3; } A;
  };`;
  const [choices] = await enumsIn(text, "A.F");
  const from = text.lastIndexOf("speed_e");
  const definition = { from, to: from + "speed_e".length };
  expect(choices?.resetChoices.map((one) => one.definition)).toEqual([definition, definition]);
  for (const value of [FAST, { ...FAST, definition, value: 2n }]) {
    const result = await edited(text, (sheet, declared) => [
      { kind: "reset", at: declared(fieldIn(sheet, "A.F")), value },
    ]);
    expect(result.refusal).not.toBe("");
    expect(result.text).toBe(text);
  }
});

test("a bound reset follows enum edits, while an overridden reset stays literal", async () => {
  const text = `enum mode_e { off = 0; on = 1; };
reg t { field { encode = mode_e; } F[2] = 1; };
addrmap top { t A; t B; B.F->reset = 1; };`;
  const bound = await edited(text, (sheet, declared) => [
    {
      kind: "reset",
      at: declared(fieldIn(sheet, "A.F")),
      value: { type: "mode_e", name: "on", value: 1n, definition: { from: 5, to: 11 } },
    },
  ]);
  expect(bound.refusal).toBe("");
  const result = await withEnum(bound.text, "A.F", {
    name: "state_e",
    members: [
      { name: "off", was: "off", value: 0n },
      { name: "run", was: "on", value: 3n },
    ],
  });
  expect(result.refusal).toBe("");
  expect(result.text).toContain("bit'(state_e::run)");
  expect(result.after?.fields(0)[0]).toMatchObject({ reset: 3n, resetSource: "state_e::run" });
  expect(result.after?.fields(1)[0]).toMatchObject({ reset: 1n, resetSource: "" });
  expect(result.undone).toBe(bound.text);
});

test("keywords in enum and member names keep their escapes in the reset", async () => {
  const text = "enum \\reg { \\field = 1; }; addrmap top { reg { field {} F = 0; } A; };";
  const result = await edited(text, async (sheet, declared, enumsOf) => {
    const field = fieldIn(sheet, "A.F");
    const [value] = (await enumsOf(field)).resetChoices;
    return [{ kind: "reset", at: declared(field), value }];
  });
  expect(result.refusal).toBe("");
  expect(result.text).toContain("F = bit'(\\reg::\\field)");
  expect(result.after?.fields(0)[0]).toMatchObject({ reset: 1n, resetSource: "reg::field" });
});

test("a 128-bit reset can switch between a number and a member and follow a renumber", async () => {
  const text = `enum wide_e { high = 128'h10000000000000001; };
addrmap top { reg { regwidth = 128; field { encode = wide_e; } F[128] = 128'h10000000000000001; } A; };`;
  const value = (1n << 64n) + 1n;
  const bound = await edited(text, async (sheet, declared, enumsOf) => {
    const field = fieldIn(sheet, "A.F");
    const [choice] = (await enumsOf(field)).resetChoices;
    expect(choice).toMatchObject({ type: "wide_e", name: "high", value });
    return [{ kind: "reset", at: declared(field), value: choice }];
  });
  expect(bound.refusal).toBe("");
  expect(bound.text).toContain("F[128] = bit'(wide_e::high)");
  expect(bound.after?.fields(0)[0]).toMatchObject({ reset: value, resetSource: "wide_e::high" });
  const next = (1n << 128n) - 1n;
  const changed = await withEnum(bound.text, "A.F", {
    name: "wide_e",
    members: [{ name: "higher", was: "high", value: next }],
  });
  expect(changed.refusal).toBe("");
  expect(changed.after?.fields(0)[0]).toMatchObject({ reset: next, resetSource: "wide_e::higher" });
  const literal = await edited(changed.text, (sheet, declared) => [
    { kind: "reset", at: declared(fieldIn(sheet, "A.F")), value: next },
  ]);
  expect(literal.refusal).toBe("");
  expect(literal.text).toContain("F[128] = 128'hFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF;");
  expect(literal.after?.fields(0)[0]).toMatchObject({ reset: next, resetSource: "" });
  expect(literal.undone).toBe(changed.text);
});

test.each([
  "longint'(wide_e::low)",
  "(longint unsigned'((wide_e::low)))",
  "((longint'(wide_e::low)))",
])("%s names a member only if all bits fit, including after edits", async (expression) => {
  const text = `enum wide_e { low = 128'h0; high = 128'h10000000000000001; };
addrmap top { reg { regwidth = 128; field { encode = wide_e; } F[128] = ${expression}; } A; };`;
  const value = (1n << 64n) + 1n;
  const changed = await withEnum(text, "A.F", {
    name: "wide_e",
    members: [
      { name: "low", was: "low", value: value + 1n },
      { name: "high", was: "high", value },
    ],
  });
  expect(changed.before.fields(0)[0]).toMatchObject({ reset: 0n, resetSource: "wide_e::low" });
  expect(changed).toMatchObject({ refusal: "Reset too wide", text });
  const imported = await edited(text.replace("wide_e::low", "wide_e::high"), () => []);
  expect(imported.before.fields(0)[0]).toMatchObject({ reset: 1n, resetSource: "" });
});

test("an override resolves an enum at the override even when the field shadows its name", async () => {
  const text = `${SPEED} addrmap top {
    reg { enum speed_e { stop = 0; }; field { encode = speed_e; } F[2] = 0; } A;
    A.F->reset = 0;
  };`;
  const changed = await edited(text, async (sheet, declared, enumsOf) => {
    const field = fieldIn(sheet, "A.F");
    const choices = await enumsOf(field);
    expect(choices.resetChoices).toContainEqual(FAST);
    return [{ kind: "reset", at: declared(field), value: FAST }];
  });
  expect(changed).toMatchObject({
    refusal: "",
    text: text.replace("->reset = 0", "->reset = bit'(speed_e::fast)"),
  });
});

test("a batch can rename a field before an enum and bind a later reset to it", async () => {
  const text = `addrmap top {
    reg { field {} A[2] = 0; } R1;
    enum mode_e { off = 0; on = 1; };
    reg { field {} B[2] = 0; } R2;
  };`;
  const result = await edited(text, async (sheet, declared, enumsOf) => {
    const field = fieldIn(sheet, "R2.B");
    const on = (await enumsOf(field)).resetChoices.find(({ name }) => name === "on");
    expect(on).toBeDefined();
    return [
      { kind: "name", at: declared(fieldIn(sheet, "R1.A")), name: "LONG_NAME" },
      { kind: "reset", at: declared(field), value: on },
    ];
  });
  expect(result.refusal).toBe("");
  expect(result.text).toBe(
    text.replace("A[2]", "LONG_NAME[2]").replace("B[2] = 0", "B[2] = bit'(mode_e::on)"),
  );
  expect(result.undone).toBe(text);
});

test("a queued reset survives removal of the optional escape from its enum name", async () => {
  const text = "enum \\x { on = 1; }; addrmap top { reg { field {} F; } A; };";
  await edited(text, async (sheet, declared, enumsOf) => {
    const field = fieldIn(sheet, "A.F");
    const [value] = (await enumsOf(field)).resetChoices;
    const queue = new EditQueue(() => undefined);
    queue.add({ edits: [{ kind: "reset", at: declared(field), value }], settle: () => undefined });
    queue.follow([{ from: 5, to: 6, insert: "" }]);
    const [pending] = queue.first?.pending.edits ?? [];
    expect(pending).toMatchObject({
      kind: "reset",
      value: { type: "x", name: "on", definition: { from: 5, to: 6 } },
    });
    return [];
  });
});
