import { describe, expect, test } from "bun:test";
import { edited } from "../../../tests/support/edited.ts";
import type { EnumContent } from "./edits.ts";
import type { Sheet } from "./sheet.ts";

const F = "field { sw = rw; hw = r; }";

function fieldIn(sheet: Sheet, path: string) {
  const [name = "", ...around] = path.split(".").toReversed();
  const node = sheet.nodeAt(around.toReversed().join("."));
  return { node, field: sheet.fields(node).findIndex((one) => one.name === name) };
}

/** The text after a new enum, or after a change of the one that the field has. */
function withEnum(text: string, path: string, to: EnumContent, isNew = false) {
  return edited(text, (sheet, declared) => {
    const { node, field } = fieldIn(sheet, path);
    const name = sheet.settings({ node, field }).get("encode") ?? "";
    const from = { name, members: sheet.members(node, field) };
    const at = declared({ node, field });
    return [isNew ? { kind: "enum", at, to } : { kind: "enum", at, from, to }];
  });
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
    "Used elsewhere",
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

test("a new value does not change the reset of a field without the enum", async () => {
  const text = `enum mode_e { off = 0; on = 1; };
addrmap top {
  reg { field { encode = mode_e; } F[2] = mode_e::on; } A;
  reg { field {} G[2] = mode_e::off; } B;
};
`;
  expect(await withEnum(text, "A.F", modes(3n, 1n))).toMatchObject({
    refusal: "Also resets G",
    text,
  });
  const { refusal, after } = await withEnum(text, "A.F", modes(0n, 2n));
  expect(refusal).toBe("");
  expect(after?.field(after.nodeAt("A"), 0).reset).toBe(2n);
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
  const { before } = await edited(text, () => []);
  const enums = (path: string) => before.enumsFor(fieldIn(before, path));
  expect(["A.F", "B.F", "C.F"].map(enums)).toEqual([["a_e", "in_e"], ["a_e"], ["a_e", "late_e"]]);
  expect(before.withSameEnum(fieldIn(before, "A.F"))).toHaveLength(1);
  expect(before.withSameEnum(fieldIn(before, "B.F"))).toHaveLength(2);
});
