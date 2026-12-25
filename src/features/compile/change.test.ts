import { describe, expect, test } from "bun:test";
import type { MapEdit } from "./edits.ts";
import { startReader } from "./reader.ts";
import { Sheet, type Declaration } from "./sheet.ts";

const FIELD = "field { sw = rw; hw = r; }";

type Distribute<T> = T extends unknown ? Omit<T, "at"> : never;
type Wanted = Distribute<Exclude<MapEdit, { kind: "addRegister" }>>;

/** Changes the thing with a path such as `Q1.A` as the page does it. */
function edit(text: string, path: string, wanted: Wanted) {
  const { read, answer } = startReader();
  const { columns } = read({ text, partial: false });
  if (!columns) return "invalid";
  const sheet = new Sheet(columns);
  const at = declared(sheet, path);
  const result = answer({ changes: [], partial: false, edits: [{ ...wanted, at }] });
  if ("refused" in result) return result.refused;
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
  const { read } = startReader();
  const { columns } = read({
    text: edit(SHARED, "Q0.A", { kind: "reset", value: 9n }),
    partial: false,
  });
  const sheet = columns && new Sheet(columns);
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
  expect(edit(type + shown, "R.f", wanted)).toBe("Used elsewhere");
});

test("one statement can make several fields, and each has its own values", () => {
  const text = `addrmap top { reg { ${FIELD} A[4] = 1, B[4] = 2; } R; };`;
  const { columns } = startReader().read({ text, partial: false });
  const sheet = columns && new Sheet(columns);
  const uses = (property: string) =>
    sheet?.sharedBy(find(sheet, "R.A"), property).uses.map((use) => sheet.nameOf(use));
  expect(uses("name")).toEqual(["A"]);
  expect(uses("reset")).toEqual(["A"]);
  expect(uses("sw")?.toSorted()).toEqual(["A", "B"]);
});

test("a register keeps its place in the map while another one gets a folder", () => {
  const text = `addrmap top { regfile { reg { ${FIELD} F; } A; reg { ${FIELD} F; } B; } BLOCK; };`;
  const changed = edit(text, "BLOCK.A", { kind: "folder", path: ["Clock"] });
  const { columns } = startReader().read({ text: changed, partial: false });
  const sheet = columns && new Sheet(columns);
  const folders = ["BLOCK.A", "BLOCK.B"].map((path) => sheet?.folder(find(sheet, path).node));
  expect(folders).toEqual(["Clock", "BLOCK"]);
});

test("a value knows what else changes with it", () => {
  const { columns } = startReader().read({ text: SHARED, partial: false });
  const sheet = columns && new Sheet(columns);
  const sharedBy = (path: string, property: string) => {
    const shared = sheet?.sharedBy(find(sheet, path), property);
    return `${shared?.type} × ${shared?.uses.length}`;
  };
  expect(sharedBy("Q0.A", "sw")).toBe("queue_t × 3");
  expect(sharedBy("Q0.A", "reset")).toBe("queue_t × 2");
  expect(sharedBy("Q0", "name")).toBe(" × 1");
  expect(sharedBy("Q1.A", "reset")).toBe("queue_t × 1");
});

describe("the map refuses", () => {
  const implicit = `addrmap top {\n  reg { ${FIELD} a; ${FIELD} b; } A @ 0x0;\n  reg { ${FIELD} a; } B;\n};\n`;
  test.each<[string, string, string, Wanted, string]>([
    ["to move what follows", implicit, "A", { kind: "offset", offset: 0x10n }, "Also moves B"],
    ["to delete below others", implicit, "A", { kind: "delete" }, "Also moves B"],
    ["to delete a lower field", implicit, "A.a", { kind: "delete" }, "Also moves b"],
    [
      "an address that is not there",
      implicit,
      "B",
      { kind: "offset", offset: 0x10n },
      "Not in source",
    ],
  ])("%s", (_name, text, path, wanted, reason) => {
    expect(edit(text, path, wanted)).toBe(reason);
  });
});
