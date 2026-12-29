import { describe, expect, test } from "bun:test";
import type { MapEdit } from "./edits.ts";
import { startReader, type Answer } from "./reader.ts";
import { Sheet, type Declaration } from "./sheet.ts";

const FIELD = "field { sw = rw; hw = r; }";

type Distribute<T> = T extends unknown ? Omit<T, "at"> : never;
type Wanted = Distribute<Exclude<MapEdit, { kind: "addRegister" }>>;

const NOTHING = { map: undefined, bases: [], number: 1, partial: false };

function sheetIn(answer: Answer) {
  return "shown" in answer && answer.shown ? new Sheet(answer.shown.columns) : undefined;
}

function read(text: string) {
  return sheetIn(startReader().answer({ ...NOTHING, text }));
}

/** Changes the thing with a path such as `Q1.A` as the page does it. */
function edit(text: string, path: string, wanted: Wanted) {
  return editAll(text, (sheet) => [{ ...wanted, at: declared(sheet, path) }]);
}

function deleteAll(text: string, ...paths: readonly string[]) {
  return editAll(text, (sheet) =>
    paths.map((path) => ({ kind: "delete", at: declared(sheet, path) })),
  );
}

function editAll(text: string, wanted: (sheet: Sheet) => readonly MapEdit[]) {
  const { answer } = startReader();
  const sheet = sheetIn(answer({ ...NOTHING, text }));
  if (!sheet) return "invalid";
  const result = answer({ ...NOTHING, changes: [], edits: wanted(sheet) });
  if ("refused" in result) return result.refused;
  if ("base" in result || "fact" in result) return "invalid";
  return (result.changes ?? []).reduce(
    (before, { from, to, insert }) => before.slice(0, from) + insert + before.slice(to),
    text,
  );
}

function find(sheet: Sheet, path: string): Declaration {
  const [field, ...around] = path.split(".").toReversed();
  const pathOf = (node: number): string =>
    node < 0 ? "" : `${pathOf(sheet.parent(node))}${sheet.name(node)}.`;
  for (let node = 0; node < sheet.size; node += 1) {
    if (pathOf(node) === `${path}.`) return { node, field: -1 };
    if (pathOf(node) !== `${around.toReversed().join(".")}.`) continue;
    const index = sheet.fields(node).findIndex(({ name }) => name === field);
    if (index >= 0) return { node, field: index };
  }
  return { node: -1, field: -1 };
}

function declared(sheet: Sheet, path: string) {
  const found = find(sheet, path);
  const { node, field } = found;
  const isField = field >= 0;
  return {
    user: sheet.span(node),
    own: isField ? sheet.fieldSpan(node, field) : sheet.span(node),
    type: isField ? sheet.fieldTypeSpan(node, field) : sheet.typeSpan(node),
    name: path.split(".").at(-1) ?? "",
    around: sheet.around(found),
  };
}

const SHARED = `reg queue_t { ${FIELD} A[8] = 0x5; ${FIELD} B[8]; }; // two of them
addrmap top {
  queue_t Q0 @ 0x0;
  queue_t Q1 @ 0x4;
  Q1.A->reset = 0x7; // slower
  regfile { queue_t Q2; } PORT[2] @ 0x10;
};
`;

describe("an edit changes only the smallest part of the text", () => {
  test.each<[string, string, Wanted, string, string]>([
    ["a name", "Q0", { kind: "name", name: "FIRST" }, "Q0", "FIRST"],
    ["an address", "Q1", { kind: "offset", offset: 0x8n }, "Q1 @ 0x4", "Q1 @ 0x8"],
    ["the reset of a type", "Q0.A", { kind: "reset", value: 9n }, "A[8] = 0x5", "A[8] = 0x9"],
    [
      "the reset of an override",
      "Q1.A",
      { kind: "reset", value: 9n },
      "reset = 0x7",
      "reset = 0x9",
    ],
    [
      "the access of a type",
      "Q0.B",
      { kind: "software", from: "rw", to: "r" },
      `${FIELD} B[8]`,
      "field { sw = r; hw = r; } B[8]",
    ],
  ])("%s", (_name, path, wanted, before, after) => {
    expect(edit(SHARED, path, wanted)).toBe(SHARED.replace(before, after));
  });
});

test("the reset of a type stays below an override", () => {
  const sheet = read(edit(SHARED, "Q0.A", { kind: "reset", value: 9n }));
  const resets = ["Q0.A", "Q1.A", "PORT.Q2.A"].map((path) => {
    const { node, field } = sheet ? find(sheet, path) : { node: -1, field: -1 };
    return sheet?.field(node, field).reset;
  });
  expect(resets).toEqual([9n, 7n, 9n]);
});

test("a new name reaches each use, or the text stays", () => {
  const map = `addrmap top { reg { ${FIELD} f; ${FIELD} reset; } R; R.f->reset = 0; };\n`;
  const wanted = { kind: "name", name: "g" } as const;
  const renamed = map.replace("} f;", "} g;").replace("R.f", "R.g");
  expect(edit(map, "R.f", wanted)).toBe(renamed);
  // The name of a property is no use of the field.
  expect(edit(map, "R.reset", wanted)).toBe(map.replace("} reset;", "} g;"));
  const type = `reg f_t { ${FIELD} f; };\naddrmap other { f_t R; R.f->reset = 0; };\n`;
  const shown = "addrmap top { f_t R; };\n";
  const all = type.replace("} f;", "} g;").replace("R.f", "R.g");
  expect(edit(type + shown, "R.f", wanted)).toBe(all + shown);
});

test("one statement can make several fields, and each has its own values", () => {
  const text = `addrmap top { reg { ${FIELD} A[4] = 1, B[4] = 2; } R; };`;
  const sheet = read(text);
  const uses = (property: string) =>
    sheet?.sharedBy(find(sheet, "R.A"), property).uses.map((use) => sheet.nameOf(use));
  expect(uses("name")).toEqual(["A"]);
  expect(uses("reset")).toEqual(["A"]);
  expect(uses("sw")?.toSorted()).toEqual(["A", "B"]);
});

test("a register keeps its place in the map while another one gets a folder", () => {
  const text = `addrmap top { regfile { reg { ${FIELD} F; } A; reg { ${FIELD} F; } B; } BLOCK; };`;
  const changed = edit(text, "BLOCK.A", { kind: "folder", path: ["Clock"] });
  const sheet = read(changed);
  const folders = ["BLOCK.A", "BLOCK.B"].map((path) => sheet?.folder(find(sheet, path).node));
  expect(folders).toEqual(["Clock", "BLOCK"]);
});

test("a value knows what else changes with it", () => {
  const sheet = read(SHARED);
  const sharedBy = (path: string, property: string) => {
    const shared = sheet?.sharedBy(find(sheet, path), property);
    return `${shared?.type} × ${shared?.uses.length}`;
  };
  expect(sharedBy("Q0.A", "sw")).toBe("queue_t × 3");
  expect(sharedBy("Q0.A", "reset")).toBe("queue_t × 2");
  expect(sharedBy("Q0", "name")).toBe(" × 1");
  expect(sharedBy("Q1.A", "reset")).toBe("queue_t × 1");
});

test("uses with values from a parameter tell each value that an edit replaces", () => {
  const uses = ["A 5", "B 7", "C 7", "D 5"].map((use) => use.split(" "));
  const text = `reg p_reg #(longint RST = 1) { ${FIELD} F[8] = RST; ${FIELD} G[8] = 0; };
addrmap top { ${uses.map(([name, value]) => `p_reg #(.RST(${value})) ${name};`).join(" ")} };
`;
  const sheet = read(text);
  const others = (path: string, property: string) =>
    sheet
      ?.otherValues(find(sheet, path), property)
      .map(({ use, count }) => [
        sheet.path(use.node),
        sheet.field(use.node, use.field).reset,
        count,
      ]);
  expect(others("A.F", "reset")).toEqual([["B", 7n, 2]]);
  expect(others("C.F", "reset")).toEqual([["A", 5n, 2]]);
  expect(others("A.G", "reset")).toEqual([]);
  expect(others("A.F", "sw")).toEqual([]);
});

describe("the map refuses", () => {
  const list = `addrmap top { reg { ${FIELD} a[2], b[2]; } A, B; reg { ${FIELD} a; } C @ 0x20; };`;
  const implicit = `addrmap top {\n  reg { ${FIELD} a; ${FIELD} b; } A @ 0x0;\n  reg { ${FIELD} a; } B;\n};\n`;
  test.each<[string, string, string, Wanted, string]>([
    ["to move what follows", implicit, "A", { kind: "offset", offset: 0x10n }, "Also moves B"],
    ["to delete below others", implicit, "A", { kind: "delete" }, "Also moves B"],
    [
      "to delete a field below one of its statement",
      list,
      "A.a",
      { kind: "delete" },
      "Also moves b",
    ],
    [
      "to delete a register before one of its statement",
      list,
      "A",
      { kind: "delete" },
      "Also moves B",
    ],
    ["to delete a lower field", implicit, "A.a", { kind: "delete" }, "Also moves b"],
  ])("%s", (_name, text, path, wanted, reason) => {
    expect(edit(text, path, wanted)).toBe(reason);
  });
});

/** A line for each of these, without the ones that a deletion took. */
function without(text: string, ...lines: readonly string[]) {
  return text
    .split("\n")
    .filter((line) => !lines.includes(line.trim()))
    .join("\n");
}

const LINES = `addrmap top {
  reg queue_t { ${FIELD} A[8]; ${FIELD} B[8]; };
  queue_t Q0 @ 0x0;
  queue_t Q1 @ 0x4;
  Q1.A->reset = 0x7;
  Q1.B->reset = 0x7;
  queue_t P0 @ 0x10, P1 @ 0x14, P2 @ 0x18;
  Q0.A->next = P2.A;
  P0.A->reset = 0x1;
};
`;

describe("a deletion", () => {
  test("takes the assignments to a register with it, and leaves no empty line", () => {
    expect(deleteAll(LINES, "Q1")).toBe(
      without(LINES, "queue_t Q1 @ 0x4;", "Q1.A->reset = 0x7;", "Q1.B->reset = 0x7;"),
    );
  });

  test("takes any of the registers of one statement", () => {
    const text = LINES.replace("  Q0.A->next = P2.A;\n", "");
    const line = "queue_t P0 @ 0x10, P1 @ 0x14, P2 @ 0x18;";
    const bare = without(text, "P0.A->reset = 0x1;");
    expect(deleteAll(text, "P0", "P1", "P2")).toBe(without(bare, line));
    expect(deleteAll(text, "P2", "P0")).toBe(bare.replace(line, "queue_t P1 @ 0x14;"));
    expect(deleteAll(text, "P1", "P2")).toBe(text.replace(line, "queue_t P0 @ 0x10;"));
    const inline = `addrmap top {\n  reg { ${FIELD} A; } R0, R1;\n  reg { ${FIELD} A; } S;\n};\n`;
    expect(deleteAll(inline, "R0", "R1")).toBe("Also moves S");
    const fixed = inline.replace("R0, R1", "R0 @ 0x0, R1 @ 0x4").replace("S;", "S @ 0x8;");
    expect(deleteAll(fixed, "R0", "R1")).toBe(
      without(fixed, `reg { ${FIELD} A; } R0 @ 0x0, R1 @ 0x4;`),
    );
  });

  test("takes the first of one statement, with others behind the statement", () => {
    const text = `addrmap top { reg { ${FIELD} a; } A @ 0x0, B @ 0x4; reg { ${FIELD} a; } C @ 0x8; };`;
    expect(deleteAll(text, "A")).toBe(text.replace("A @ 0x0, B", "B"));
  });

  test("of a register that another one uses is refused with the user", () => {
    expect(deleteAll(LINES, "P2")).toBe("Used by Q0.A");
  });

  test.each([
    [["Q0"], 1],
    [["Q1"], 2],
    [["Q1", "P0"], 3],
    [["P1"], 0],
  ])("takes as many assignments with %p as the page told, or is refused", (paths, count) => {
    const { answer } = startReader();
    const first = answer({ ...NOTHING, text: LINES });
    const sheet = sheetIn(first);
    expect(sheet).toBeDefined();
    if (!sheet || !("shown" in first)) return;
    const known = { ...NOTHING, map: first.shown?.map };
    const places = paths.map((path) => find(sheet, path).node);
    expect(answer({ ...known, about: "assignments", places })).toEqual({
      fact: { assignments: count },
    });
    const told = (assignments: number) =>
      answer({
        ...known,
        number: 2,
        changes: [],
        edits: paths.map((path) => ({ kind: "delete", at: declared(sheet, path), assignments })),
      });
    expect(told(count + 1)).toHaveProperty("refused");
    if (count > 0) expect(told(0)).toHaveProperty("refused");
    expect(told(count)).toMatchObject({ assignments: count });
  });
});

test("a type stays without the register that it was declared with", () => {
  const text = `addrmap top {\n  reg queue_t { ${FIELD} A; } Q0 @ 0x0;\n  queue_t Q1 @ 0x4;\n};\n`;
  expect(deleteAll(text, "Q0")).toBe(text.replace(" Q0 @ 0x0;", ";"));
});

function mapWith(body: string) {
  return `addrmap top {\n${body}};\n`;
}

function addBehindR(text: string) {
  return editAll(text, (sheet) => [
    { kind: "addRegister", at: declared(sheet, "R"), name: "NEW", offset: 0x20n },
  ]);
}

describe("the text that an edit leaves", () => {
  const BLOCK = mapWith(`  reg {\n    ${FIELD} A[0:0];\n  } R @ 0x0;\n`);
  const CRLF = BLOCK.replaceAll("\n", "\r\n");
  const SHORT = mapWith(`  reg { ${FIELD} A[0:0]; } R @ 0x0;\n`);

  test.each<[string, string]>([
    ["in lines", BLOCK],
    ["with the line ends of Windows", CRLF],
    ["in one line", SHORT],
  ])("has no new blanks at the end of a line, %s", (_name, text) => {
    const texts = [
      editAll(text, (sheet) => [
        { kind: "addField", at: declared(sheet, "R"), name: "NEW", bit: 1 },
      ]),
      editAll(text, (sheet) => [
        { kind: "addRegister", at: declared(sheet, "R"), name: "NEW", offset: 4n },
      ]),
      edit(text, "R.A", { kind: "reset", value: 1n }),
      edit(text, "R", { kind: "property", property: "desc", value: { text: "one\ntwo" } }),
      edit(text, "R", { kind: "folder", path: ["Clock"] }),
    ];
    for (const changed of texts) {
      expect(changed).toContain("addrmap");
      expect(changed).not.toBe(text);
      expect(changed).not.toMatch(/[ \t]+\r?$/mu);
      expect(/(?<!\r)\n/u.test(changed)).toBe(text !== CRLF);
    }
  });

  test("keeps a comment with the statement below it, and parts no list of registers", () => {
    const S = `reg { ${FIELD} A; } S @ 0x4;`;
    const commented = mapWith(`  reg { ${FIELD} A; } R @ 0x0;\n  // about S\n  ${S}\n`);
    expect(addBehindR(commented)).toContain(`R @ 0x0;\n  reg {`);
    expect(addBehindR(commented)).toEndWith(`} NEW @ 0x20;\n  // about S\n  ${S}\n};\n`);
    const type = `  reg queue_t { ${FIELD} A; };\n`;
    const list = mapWith(`${type}  queue_t R @ 0x0, P0 @ 0x4, P1 @ 0x8;\n`);
    expect(addBehindR(list)).toContain("queue_t R @ 0x0, P0 @ 0x4, P1 @ 0x8;\n  reg {");
  });
});

test("a folder of a register with a named type stays at that use", () => {
  const text = `addrmap top {\n  reg queue_t { ${FIELD} A; } Q0 @ 0x0;\n  queue_t Q1 @ 0x4;\n};\n`;
  const changed = edit(text, "Q0", { kind: "folder", path: ["Clock"] });
  const sheet = read(changed);
  const folders = ["Q0", "Q1"].map((path) => sheet?.folder(find(sheet, path).node));
  expect(folders).toEqual(["Clock", "top"]);
});

/** Without a group of its own, a register is in the folder of what is around it. */
function folderAfter(changed: string, path: string) {
  const sheet = read(changed);
  return sheet ? sheet.folder(find(sheet, path).node) : changed;
}

test("a folder from an assignment or a default changes, and goes away or the edit is refused", () => {
  const own = `reg { doc_group = '{"Own"}; ${FIELD} A; }`;
  const text = `property doc_group { type = string[]; component = reg; };
addrmap top {
  ${own} BOTH @ 0x0;
  reg { ${FIELD} A; } NONE @ 0x4;
  regfile { default doc_group = '{"Default"}; ${own.replace("Own", "In")} OWN; reg { ${FIELD} A; } BARE; } BLOCK @ 0x10;
  BOTH->doc_group = '{"Assigned"};
};
`;
  const folder = (path: string, to: readonly string[]) =>
    folderAfter(edit(text, path, { kind: "folder", path: to }), path);
  expect(folder("BOTH", ["New"])).toBe("New");
  expect(folder("BLOCK.BARE", ["New"])).toBe("New");
  expect(folder("BOTH", [])).toBe("top");
  expect(folder("NONE", [])).toBe("top");
  expect(folder("BLOCK.BARE", [])).toBe("Set elsewhere");
  expect(folder("BLOCK.OWN", [])).toBe("Set elsewhere");
});

function mapAt(address: string) {
  return `addrmap top { reg { ${FIELD} A; } R @ ${address}; reg { ${FIELD} A; } S @ 0x10_0000; };`;
}

test.each([
  ["0x0000_0100", 0x104n, "0x0000_0104"],
  ["0x100", 0x12344n, "0x12344"],
  ["0x1_0000", 0x20000n, "0x2_0000"],
  ["0x00fc", 0xacn, "0x00ac"],
  ["1_000", 12_000n, "12_000"],
  ["32'h0000_0010", 0x20n, "32'h0000_0020"],
])("a new number for %s has the same form", (before, offset, after) => {
  expect(edit(mapAt(before), "R", { kind: "offset", offset })).toBe(mapAt(after));
});

function fieldWith(properties: string) {
  return `addrmap top { reg { field {${properties}} A[8] = 0x5; } R; };`;
}

test("another access takes the properties of the one before with it", () => {
  const own = fieldWith(" sw = rw; hw = r; woclr; rclr; ");
  const software = (from: string, to: string) =>
    edit(own, "R.A", { kind: "software", from, to }).replaceAll(/\s+/gu, " ");
  expect(software("w1crc", "rw")).toBe(fieldWith(" sw = rw; hw = r; "));
  expect(software("w1crc", "w1c")).toBe(fieldWith(" sw = rw; hw = r; woclr; "));
  expect(software("w1crc", "w1src")).toBe(fieldWith(" sw = rw; hw = r; rclr; onwrite = woset; "));
  expect(software("w1crc", "r")).toBe(fieldWith(" sw = r; hw = r; rclr; ").replace(" rclr;", ""));
});

test("two properties in an empty body leave no line with only blanks", () => {
  const text = "addrmap top {\n  reg {\n    field {} A[0:0] = 0;\n  } R;\n};\n";
  const wanted: Wanted = { kind: "software", from: "rw", to: "w1crc" };
  const changed = edit(text, "R.A", wanted);
  expect(changed).toContain("field { onwrite = woclr; onread = rclr; }");
  expect(changed).not.toMatch(/[ \t]\r?\n/u);
  // A text of the user keeps all of its lines.
  const note: Wanted = { kind: "property", property: "desc", value: { text: "a\n  \nb" } };
  expect(edit(text, "R", note)).toContain('"a\n  \nb"');
});

test("a reset beside the bits goes, and an address comes where the text has none", () => {
  const text = `addrmap top { reg { ${FIELD} A[8] = 0x5; } R; };`;
  expect(edit(text, "R.A", { kind: "reset", value: undefined })).toBe(text.replace(" = 0x5", ""));
  expect(edit(text, "R", { kind: "offset", offset: 0x10n })).toBe(text.replace("R;", "R @ 0x10;"));
});

test("a width without a range stays one if the lowest bit stays", () => {
  const text = `addrmap top { reg { ${FIELD} A[8]; } R; };`;
  const to = (msb: number, lsb: number) =>
    edit(text, "R.A", { kind: "bits", from: { msb: 7, lsb: 0 }, to: { msb, lsb } });
  expect(to(3, 0)).toBe(text.replace("A[8]", "A[4]"));
  expect(to(8, 1)).toBe(text.replace("A[8]", "A[8:1]"));
});

test("an edit that another part of the text undoes is refused", () => {
  const text = `addrmap top { default reset = 0x3; reg { field { sw = rw; reset = 0x1; } A[8]; } R; };`;
  expect(edit(text, "R.A", { kind: "reset", value: 5n })).toBe(text.replace("0x1", "0x5"));
  expect(edit(text, "R.A", { kind: "reset", value: undefined })).toBe("Set elsewhere");
});

test("what the library has against an edit comes in the words of the page", () => {
  const field = "field { sw = rw; hw = r; reset = 0; }";
  const text = `addrmap top { reg { ${field} A[4]; ${field} B[4]; } R; reg { ${FIELD} A; } S; };`;
  const refused = (path: string, wanted: Wanted) => edit(text, path, wanted);
  expect(refused("R.A", { kind: "reset", value: 0x100n })).toBe("Reset too wide");
  expect(refused("R.A", { kind: "property", property: "we", value: true })).toBe("Needs hw = w");
  expect(refused("R.A", { kind: "name", name: "field" })).toBe("Reserved word");
  expect(refused("R.A", { kind: "name", name: "B" })).toBe("Name in use");
  expect(refused("S", { kind: "name", name: "R" })).toBe("Name in use");
  expect(refused("R.B", { kind: "bits", from: { msb: 7, lsb: 4 }, to: { msb: 4, lsb: 1 } })).toBe(
    "Overlaps A",
  );
  const ranges = text.replace("A[4]", "A[3:0]").replace("B[4]", "B[7:4]");
  const bits = { kind: "bits", from: { msb: 7, lsb: 4 }, to: { msb: 6, lsb: 3 } } as const;
  expect(edit(ranges, "R.B", bits)).toBe("Overlaps A");
  const counted = { kind: "property", property: "counter", value: true } as const;
  expect(edit(ranges.replace("reset = 0; }", "reset = 0; intr; }"), "R.A", counted)).toBe(
    "counter excludes intr",
  );
});

test("an edit of what a macro writes says so", () => {
  const macros = "`define REG(name) reg { field {} f; } name\n`define AT(a) @ a\n";
  const text = `${macros}addrmap top { \`REG(A); reg { field {} f; } B \`AT(0x10); };`;
  for (const path of ["A", "B"]) {
    expect(edit(text, path, { kind: "name", name: "C" })).toBe("Not in source");
  }
});

const word = (value: string) => ({ word: value });
test.each<[string, string, Wanted, string]>([
  ["software access", "", { kind: "property", property: "sw", value: word("na") }, "Never read"],
  ["access", "", { kind: "software", from: "rw", to: "w" }, "Never read"],
  ["once", "", { kind: "property", property: "hw", value: word("w1") }, "Not for hw"],
  [
    "pulse",
    "singlepulse;",
    { kind: "bits", from: { msb: 0, lsb: 0 }, to: { msb: 1, lsb: 0 } },
    "singlepulse needs 1 bit, reset 0",
  ],
  [
    "narrower field",
    "fieldwidth = 1;",
    { kind: "bits", from: { msb: 0, lsb: 0 }, to: { msb: 1, lsb: 0 } },
    "Width set elsewhere",
  ],
  [
    "effect that only an external register can have",
    "",
    { kind: "property", property: "onread", value: word("ruser") },
    "Needs external",
  ],
])("an edit of the %s tells what is against it", (_name, more, wanted, refusal) => {
  const text = `addrmap top { reg { field { sw = rw; hw = w; we; ${more} } A[0:0] = 0; } R; };`;
  expect(edit(text, "R.A", wanted)).toBe(refusal);
});

test("a width of the access is refused also if it is too small", () => {
  const text = `addrmap top { reg { ${FIELD} A; } R; };`;
  const wanted: Wanted = { kind: "property", property: "accesswidth", value: 4n };
  expect(edit(text, "R", wanted)).toBe("accesswidth not possible");
});

/** Two registers of one type, with assignments to the second one. */
function twoOf(properties: string, ...assignments: readonly string[]) {
  const lines = assignments.map((one) => `  ${one}\n`).join("");
  return `addrmap top {
  reg r_t {
    field {${properties}} EN[0:0] = 1;
  };
  r_t A @ 0x0;
  r_t B @ 0x4;
${lines}};
`;
}

const BASE = " sw = rw; hw = r; ";

test.each([
  ["register", "", "Channel"],
  ["field", ".EN", "Enable"],
])("a shared %s display name leaves the override alone", (_kind, suffix, original) => {
  const text = `reg r_t { name = "Channel"; field { name = "Enable"; } EN; };
addrmap top { r_t A; r_t B; r_t C; C${suffix}->name = "Local"; };`;
  const path = (register: string) => register + suffix;
  const sheet = read(text);
  const shared = sheet?.sharedBy(find(sheet, path("A")), "displayName");
  expect(shared?.uses.map(({ node }) => sheet?.name(node))).toEqual(["A", "B"]);
  const rename: Wanted = { kind: "property", property: "name", value: { text: "New" } };
  expect(edit(text, path("A"), rename)).toBe(text.replace(original, "New"));
  expect(edit(text, path("C"), rename)).toBe(text.replace("Local", "New"));
  expect(edit(text, path("C"), { ...rename, value: undefined })).toBe("Set elsewhere");
});

test.each<[string, string, string, string, string]>([
  [
    "goes beside an access from outside",
    "r",
    "w1c",
    twoOf(BASE, "B.EN->sw = r;"),
    twoOf(BASE, "B.EN->sw = rw;", "B.EN->onwrite = woclr;"),
  ],
  [
    "wins there over the one in the type",
    "w1c",
    "w1s",
    twoOf(`${BASE}woclr; `, "B.EN->sw = rw;"),
    twoOf(`${BASE}woclr; `, "B.EN->sw = rw;", "B.EN->onwrite = woset;"),
  ],
  [
    "takes the place of another form of it from outside",
    "w1c",
    "w1s",
    twoOf(BASE, "B.EN->woclr = true;"),
    twoOf(BASE, "B.EN->onwrite = woset;"),
  ],
])("an effect %s", (_name, from, to, before, after) => {
  expect(edit(before, "B.EN", { kind: "software", from, to })).toBe(after);
});

test("an effect inside a type reaches the same field in each use of the type", () => {
  const text = `reg r_t { field {${BASE}} EN[0:0]; };
regfile pair_t { r_t A; r_t B; B.EN->sw = rw; };
addrmap top { pair_t X; pair_t Y; };
`;
  const sheet = read(edit(text, "Y.B.EN", { kind: "software", from: "rw", to: "w1c" }));
  const codes = ["X.A", "X.B", "Y.A", "Y.B"].map(
    (path) => sheet?.field(find(sheet, path).node, 0).software,
  );
  expect(codes).toEqual(["rw", "w1c", "rw", "w1c"]);
});

/** The registers that a new access of a field changes. */
function sharingAccess(text: string, path: string) {
  const sheet = read(text);
  const shared = sheet?.sharedBy(find(sheet, path), "sw");
  return shared?.uses.map(({ node }) => sheet?.name(node)).join(" ");
}

test("the access of a field shares what any of its properties shares", () => {
  const own = twoOf(BASE, "B.EN->sw = r;");
  expect(sharingAccess(own, "B.EN")).toBe("B");
  // An effect for A goes into the type, and B has it too.
  expect(sharingAccess(own, "A.EN")).toBe("A B");
  // Without its effect, B needs another type.
  expect(sharingAccess(twoOf(`${BASE}woclr; `, "B.EN->sw = rw;"), "B.EN")).toBe("A B");
  expect(sharingAccess(twoOf(BASE), "B.EN")).toBe("A B");
});
