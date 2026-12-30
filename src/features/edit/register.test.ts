import { describe, expect, test } from "bun:test";
import { nodeNamed, sheetOf } from "../../../tests/support/sheet.ts";
import { textOf } from "#features/compile";
import { edited, movedBetween } from "../../../tests/support/edited.ts";
import { propertyOf, trialOf, type BoxKey } from "./register.ts";

const FIELD = "field { sw = rw; hw = r; }";

test("new bits stay in the register, clear of other fields and wide enough for the reset", async () => {
  const sheet = await sheetOf(
    `addrmap top { reg { ${FIELD} HIGH[11:8] = 0xA; ${FIELD} LOW[3:0] = 0x3; } R; };`,
  );
  const node = nodeNamed(sheet, "R");
  const register = { node, name: "R", address: 0n, elementOf: () => 0, fields: sheet.fields(node) };
  const bits = (text: string) => trialOf(sheet, register, { field: 0, key: "bits" }, text);
  expect(["10:8", "11:3", "32:29", "8:11"].map((text) => bits(text).error)).toEqual([
    "Reset exceeds 0x7",
    "Overlaps LOW",
    "Max bit 31",
    "MSB ≥ LSB",
  ]);
  expect(bits("19:16")).toMatchObject({
    assignment: { kind: "bits", from: { msb: 11, lsb: 8 }, to: { msb: 19, lsb: 16 } },
    register: { fields: [{ msb: 19, lsb: 16, bits: "19:16" }, { name: "LOW" }] },
  });
  expect(bits("11:8")).not.toHaveProperty("assignment");
});

const R = `reg { ${FIELD} F[8]; }`;

function top(...lines: readonly string[]) {
  return `addrmap top {\n${lines.map((line) => `  ${line}\n`).join("")}};\n`;
}

/** Types a value into a box of the open register, and sends what the page makes of it. */
async function typed(text: string, path: string, key: BoxKey, value: string) {
  let announced = "";
  const own: string[] = [];
  const result = await edited(text, (sheet, declared) => {
    const [name = "", ...around] = path.split(".").toReversed();
    const at = sheet.nodeAt(path);
    const isField = at < 0;
    const node = isField ? sheet.nodeAt(around.toReversed().join(".")) : at;
    const fields = sheet.fields(node);
    const field = isField ? fields.findIndex((one) => one.name === name) : -1;
    const register = {
      node,
      name: sheet.name(node),
      address: sheet.address(node),
      elementOf: () => 0,
      fields,
    };
    const { assignment, also } = trialOf(sheet, register, { field, key }, value);
    if (!assignment) return [];
    announced = textOf(also ?? []);
    for (const use of sheet.sharedBy({ node, field }, propertyOf(key) ?? "").uses) {
      own.push(isField ? `${sheet.path(use.node)}.${name}` : sheet.path(use.node));
    }
    return [{ ...assignment, at: declared({ node, field }) }];
  });
  return { ...result, announced, own };
}

const PORTS = [`regfile port_t { ${R} A; ${R} B; };`, "port_t P0;", "port_t P1;"];
const BITS = `reg r_t { ${FIELD} F[4]; ${FIELD} G[4]; ${FIELD} H[31:24]; };`;

test.each<[string, BoxKey, number, string]>([
  ["R", "name", -1, "Register"],
  ["R.F", "field", 0, "Field"],
])(
  "the identifier, display name and description of %s change independently",
  async (path, key, field, desc) => {
    const source = top('reg { desc = "Register"; field { desc = "Field"; } F; } R;');
    const displayName = String.raw`  Δ "limit" \port  `;
    const description = String.raw`Route "測試" \line`;
    const at = { node: 0, field };
    const named = await typed(source, path, "displayName", displayName);
    expect(named.refusal).toBe("");
    expect(named.after?.settings(at)).toEqual(
      new Map([
        ["name", displayName],
        ["desc", desc],
      ]),
    );
    expect(named.undone).toBe(source);

    const described = await typed(named.text, path, "desc", description);
    expect(described.undone).toBe(named.text);
    const renamed = await typed(described.text, path, key, "NEW");
    expect(renamed.undone).toBe(described.text);
    expect(renamed.after?.nameOf(at)).toBe("NEW");
    expect(renamed.after?.settings(at)).toEqual(
      new Map([
        ["name", displayName],
        ["desc", description],
      ]),
    );

    const next = field < 0 ? "NEW" : "R.NEW";
    const cleared = await typed(renamed.text, next, "displayName", "");
    expect(cleared.undone).toBe(renamed.text);
    expect(cleared.after?.settings(at)).toEqual(new Map([["desc", description]]));
    const last = await typed(cleared.text, next, "desc", "");
    expect(last.undone).toBe(cleared.text);
    expect(last.after?.settings(at).size).toBe(0);
    expect(last.after?.nameOf(at)).toBe("NEW");
  },
);

describe("a typed value writes only itself, and tells what moves with it", () => {
  test.each<[string, string, string, BoxKey, string, string, readonly string[]]>([
    [
      "an address where the text has none",
      top(`${R} A;`, `${R} B;`, `${R} C;`),
      "A",
      "address",
      "0x10",
      top(`${R} A @ 0x10;`, `${R} B;`, `${R} C;`),
      ["B", "C"],
    ],
    [
      "one of two registers in a statement",
      top(`${R} A, B;`, `${R} C @ 0x20;`),
      "B",
      "address",
      "0x8",
      top(`${R} A, B @ 0x8;`, `${R} C @ 0x20;`),
      [],
    ],
    [
      "no address",
      top(`${R} A;`, `${R} B @ 0x10; // slow`, `${R} C;`),
      "B",
      "address",
      "",
      top(`${R} A;`, `${R} B; // slow`, `${R} C;`),
      ["C"],
    ],
    [
      "an address in a type, whose uses grow",
      top(...PORTS),
      "P0.B",
      "address",
      "0x8",
      top(...PORTS).replace("B;", "B @ 0x8;"),
      ["P1"],
    ],
    [
      "bits where the text has a width",
      `${BITS}\n${top("r_t X;", "r_t Y;")}`,
      "X.F",
      "bits",
      "7:0",
      `${BITS}\n${top("r_t X;", "r_t Y;")}`.replace("F[4]", "F[8]"),
      ["G"],
    ],
    [
      "bits where the text has nothing",
      top(`reg { ${FIELD} F; ${FIELD} G; } A;`),
      "A.F",
      "bits",
      "4:2",
      top(`reg { ${FIELD} F[4:2]; ${FIELD} G; } A;`),
      ["G"],
    ],
    [
      "no reset",
      top(`reg { ${FIELD} F[8] = 0x5; } A; // slow`),
      "A.F",
      "reset",
      "",
      top(`reg { ${FIELD} F[8]; } A; // slow`),
      [],
    ],
  ])("%s", async (_name, before, path, key, value, after, names) => {
    const text = before.replaceAll("\n", "\r\n");
    const result = await typed(text, path, key, value);
    expect(result).toMatchObject({ refusal: "", text: after.replaceAll("\n", "\r\n") });
    expect(result.undone).toBe(text);
    expect(result.announced).toBe(names.length > 0 ? `+ ${names.join(", ")}` : "");
    const moved = result.after ? movedBetween(result.before, result.after) : [];
    const others = moved.filter((one) => !result.own.includes(one));
    expect(new Set(others.map((one) => one.split(".").at(-1) ?? ""))).toEqual(new Set(names));
  });
});

test("an address that would put a register onto another one stays in the box", async () => {
  const text = top(`${R} A @ 0x4;`, `${R} B @ 0x20;`, `${R} C @ 0x8;`, `${R} D @ 0x10;`);
  const sheet = await sheetOf(text);
  const errorFor = (name: string, value: string) => {
    const node = nodeNamed(sheet, name);
    const register = { node, name, address: sheet.address(node), elementOf: () => 0, fields: [] };
    return trialOf(sheet, register, { field: -1, key: "address" }, value).error;
  };
  expect(errorFor("B", "")).toBe("In use");
  const behind = await sheetOf(top(`${R} A;`, `${R} B;`, `${R} C @ 0x8;`));
  const node = nodeNamed(behind, "A");
  const register = { node, name: "A", address: 0n, elementOf: () => 0, fields: [] };
  expect(trialOf(behind, register, { field: -1, key: "address" }, "0x4").error).toBe(
    "B overlaps C",
  );
});

test("an address that the container cannot have after the edit stays in the box", async () => {
  const sheet = await sheetOf(top(...PORTS));
  const node = sheet.nodeAt("P1.B");
  const register = { node, name: "B", address: 0xcn, elementOf: () => 0, fields: [] };
  const trial = (text: string) => trialOf(sheet, register, { field: -1, key: "address" }, text);
  // Each step for `B` makes `P0` larger, so `P1` moves with it.
  expect(trial("0x10").error).toBe("Next 0x0000_0018");
  expect(trial("0x4").error).toBe("In use");
  expect(trial("0x18")).toMatchObject({
    note: "0x0000_0018",
    also: [{ text: "+ " }, { text: "P1" }],
    assignment: { offset: 8n },
  });
  const { after } = await typed(top(...PORTS), "P1.B", "address", "0x18");
  expect(after?.address(after.nodeAt("P1.B"))).toBe(0x18n);
});
