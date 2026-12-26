import { describe, expect, test } from "bun:test";
import { assert, property } from "fast-check";
import { Comparison } from "./comparison.ts";
import { START, stepped, steps, type Step } from "./random-text.ts";
import { startReader, type Request } from "./reader.ts";
import { Sheet } from "./sheet.ts";
import { textOf } from "./strings.ts";

function comparedIn(answer: ReturnType<typeof startReader>["answer"], before: string, now: string) {
  const ask = (request: Request) => structuredClone(answer(request));
  const reading = ask({ text: now, number: 1, partial: false, map: undefined, bases: [] });
  const shown = "shown" in reading && reading.issues.length === 0 ? reading.shown : undefined;
  if (!shown) return undefined;
  const base = ask({ base: 1, text: before, map: shown.map, bases: [1] });
  if (!("base" in base) || !base.columns || !base.compared[0]) return undefined;
  const [older, sheet] = [new Sheet(base.columns), new Sheet(shown.columns)];
  const { comparison } = base.compared[0];
  return new Comparison(older, sheet, comparison, { map: shown.map, base: 1 });
}

/** Each difference in the terms of the older text, which no edit changes. */
function toldBy(comparison: Comparison) {
  return Array.from({ length: comparison.size }, (_, index) => {
    const { before, after, name, differences } = comparison.row(index);
    return differences.map(({ label, before: from, after: to, old, now }) => {
      const field = from < 0 && to >= 0 ? comparison.after.field(after, to).name : from;
      return [before < 0 ? name : before, label, field, old, "→", now].join(" ");
    });
  });
}

/** Asks for a revert as the page does. */
function revert(
  before: string,
  now: string,
  row: number,
  difference: number,
  announced?: readonly string[],
) {
  const { answer } = startReader();
  const comparison = comparedIn(answer, before, now);
  const reverting = comparison?.revertOf(row, difference);
  if (!comparison || !reverting) return undefined;
  const { edit, declaration } = reverting;
  const { node, field } = declaration;
  const { after: sheet } = comparison;
  const [own, type] =
    field < 0
      ? [sheet.span(node), sheet.typeSpan(node)]
      : [sheet.fieldSpan(node, field), sheet.fieldTypeSpan(node, field)];
  const name = sheet.nameOf(declaration);
  const at = { own, type, user: sheet.span(node), name, around: sheet.around(declaration) };
  const known = { map: edit.map, bases: [edit.base], number: edit.map + 1, partial: false };
  const result = answer({
    ...known,
    changes: [],
    edits: [
      {
        ...edit,
        at,
        ...(announced && { fields: announced.map((told) => ({ node, name: told })) }),
      },
    ],
  });
  if ("refused" in result) return result.refused;
  if ("base" in result || "enums" in result) return undefined;
  const changes = result.changes ?? [];
  return {
    also: textOf(reverting.also),
    nodes: edit.nodes.map((one) => sheet.path(one)),
    fields: edit.fields.map((one) => `${sheet.path(one.node)}.${one.name}`),
    text: changes.reduce(
      (text, { from, to, insert }) => text.slice(0, from) + insert + text.slice(to),
      now,
    ),
  };
}

const FIELD = "field { sw = rw; hw = r; }";

describe("the text gets back", () => {
  const reg = `reg { ${FIELD} A[7:0] = 1; }`;
  const type = `reg r_t { ${FIELD} A[7:0] = 1; };`;
  const all = `${type} r_t P @ 0; r_t Q @ 4;`;
  test.each<[string, string, string, string]>([
    ["a name with its backslash", `${reg} \\reg;`, `${reg} R;`, `${reg} \\reg;`],
    ["an address that was not there", `${reg} R @ 4;`, `${reg} R;`, `${reg} R @ 0x4;`],
    ["no reset", `reg { ${FIELD} A; } R;`, `reg { ${FIELD} A = 1; } R;`, `reg { ${FIELD} A; } R;`],
    [
      "an access with its effect",
      `reg { field { hw = r; sw = rw; onread = rclr; } A; } R;`,
      `reg { field { hw = r; sw = r; } A; } R;`,
      `reg { field { hw = r; sw = rw; onread = rclr; } A; } R;`,
    ],
    [
      "a value of one use",
      `${all} P.A->reset = 5;`,
      all,
      `${type} r_t P @ 0; r_t Q @ 4; P.A->reset = 0x5;`,
    ],
    [
      "a value of the only use where it was",
      `${type} r_t P @ 0; P.A->reset = 5;`,
      `${type} r_t P @ 0;`,
      `${type} r_t P @ 0; P.A->reset = 0x5;`,
    ],
    [
      "the bits of a field",
      `reg { ${FIELD} A[3:0]; ${FIELD} B[12:8]; } R;`,
      `reg { ${FIELD} A[3:0]; ${FIELD} B[7:4]; } R;`,
      `reg { ${FIELD} A[3:0]; ${FIELD} B[12:8]; } R;`,
    ],
    [
      "a register at its place in the container",
      `regfile { ${reg} R @ 4; } F @ 0x100;`,
      `regfile { ${reg} R @ 8; } F @ 0x100;`,
      `regfile { ${reg} R @ 4; } F @ 0x100;`,
    ],
    [
      "a field with its access where the new text has another default",
      `reg { field { hw = r; } A; field {} B; } R;`,
      `default sw = w; reg { field { hw = r; sw = rw; } A; } R;`,
      `default sw = w; reg { field { hw = r; sw = rw; } A; field { sw = rw; hw = rw; } B[1:1]; } R;`,
    ],
    [
      "a register beside its old neighbour",
      `${reg} R @ 0; reg { desc = "a"; ${FIELD} B[3]; } S @ 4;`,
      `${reg} R @ 0;`,
      `${reg} R @ 0; reg { desc = "a"; field { sw = rw; hw = r; } B[2:0]; } S @ 0x4;`,
    ],
  ])("%s", (_name, before, now, wanted) => {
    const [older, newer] = [before, now].map((body) => `addrmap top { ${body} };`);
    const result = revert(older ?? "", newer ?? "", 0, 0);
    const text = typeof result === "object" ? result.text.replaceAll(/\s+/gu, " ") : result;
    expect(text).toBe(`addrmap top { ${wanted} };`);
  });
});

test("no revert gives a register back without one of its fields", () => {
  const [plain, interrupt] = ["", "intr;"].map(
    (more) => `reg { ${FIELD} A; field { ${more} } B; } S;`,
  );
  const now = `addrmap top { reg { ${FIELD} A; } R; };`;
  const before = (register = "") => now.replace("R; }", `R; ${register} }`);
  expect(revert(before(plain), now, 0, 0)).toHaveProperty("text");
  expect(revert(before(interrupt), now, 0, 0)).toBeUndefined();
});

test.each([
  ["the same text", `reg { desc = "b"; ${FIELD} A; } R; R->desc = "b";`],
  ["another text", `default desc = "c"; reg { desc = "b"; ${FIELD} A; } R;`],
])("no revert leaves %s from another place", (_name, body) => {
  const before = `addrmap top { reg { ${FIELD} A; } R; };`;
  expect(revert(before, `addrmap top { ${body} };`, 0, 0)).toBe("Set elsewhere");
});

const top = (body: string) => `addrmap top { ${body} };`;
const inline = (field: string) => `reg { ${field} } `;
const shared = (field: string, more = "") =>
  `reg c_t { ${field} }; ${top(`c_t TX @ 0; c_t RX @ 4; ${more}`)}`;
const pair = (one: string, other: string) => top(`${inline(one)}TX @ 0; ${inline(other)}RX @ 4;`);
const bit = (reset: string) => `${FIELD} EN[1]${reset};`;
const access = (sw: string) => `field { sw = ${sw}; hw = rw; } EN[1];`;
const range = (bits: string) => `${FIELD} A[${bits}];`;

describe("a type has the value for more than one register", () => {
  test.each<[string, string, string, string]>([
    ["a reset", pair(bit(" = 1"), bit(" = 0")), shared(bit("")), "TX.EN->reset = 0x1;"],
    ["an access", pair(access("rw"), access("r")), shared(access("w")), "TX.EN->sw = rw;"],
  ])("the register gets %s alone if the others had another one", (_name, before, now, wanted) => {
    const result = revert(before, now, 0, 0);
    expect(result).toHaveProperty("text");
    if (typeof result !== "object") return;
    expect(result.also).toBe("");
    expect(result.text.replaceAll(/\s+/gu, " ")).toBe(now.replace("4;  }", `4; ${wanted} }`));
  });

  test.each<[string, string, string, string]>([
    ["bits", pair(range("3:0"), range("7:4")), shared(range("11:8")), "Also changes RX"],
    [
      "a reset that was not there",
      pair(bit(""), bit(" = 0")),
      shared(bit(" = 1")),
      "Also changes RX",
    ],
  ])("but not %s, which only the type can have", (_name, before, now, wanted) => {
    expect(revert(before, now, 0, 0)).toBe(wanted);
  });

  test("the page tells before the revert how many it changes", () => {
    const [before, now] = [shared(bit(" = 1")), shared(bit(" = 0"))];
    expect(revert(before, now, 0, 0)).toMatchObject({ also: "c_t × 2" });
    const own = "RX.EN->reset = 1;";
    expect(revert(before, shared(bit(" = 0"), own), 0, 0)).toMatchObject({ also: "" });
    const parameter = `reg r_t #(longint V = 1) { ${FIELD} A[8] = V; }; ${top("r_t #(.V(2)) P; r_t Q;")}`;
    const plain = parameter.replace("#(.V(2)) ", "");
    expect(revert(parameter, plain, 0, 0)).toMatchObject({ also: "" });
  });

  test("the page names the registers that follow a moved one", () => {
    const four = ["R0", "R1", "R2", "R3"].map((name) => `${inline(bit(""))}${name};`);
    const now = top(four.toSpliced(1, 1).join(" "));
    expect(revert(top(four.join(" ")), now, 0, 0)).toMatchObject({ also: "+ R2, R3" });
    expect(revert(top(four.join(" ")), now, 1, 0)).toMatchObject({ also: "+ R3" });
  });
});

const fields = (a: string, ...rest: readonly string[]) =>
  top(`reg { ${[a, ...rest].map((one) => `${FIELD} ${one};`).join(" ")} } R;`);

/** Takes back the first difference with this label. */
function revertOf(before: string, now: string, label: string) {
  const comparison = comparedIn(startReader().answer, before, now);
  for (let row = 0; row < (comparison?.size ?? 0); row += 1) {
    const at = comparison?.row(row).differences.findIndex((one) => one.label === label) ?? -1;
    if (at >= 0) return revert(before, now, row, at);
  }
  return undefined;
}

const uses = (software: string, more = "") =>
  `reg r_t { field { ${software} hw = r; } A[8]; }; ${top(`r_t P; r_t Q; r_t S; ${more}`)}`;

describe("the page tells what an access changes", () => {
  test.each<[string, string, string, string]>([
    ["an effect outside", uses("sw = rw;"), uses("sw = rw;", "P.A->onwrite = woclr;"), ""],
    ["an effect as a flag outside", uses("sw = rw;"), uses("sw = rw;", "P.A->rclr;"), ""],
    [
      "an effect beside an access outside",
      uses("sw = rw;", "P.A->sw = r;"),
      uses("sw = rw;", "P.A->sw = r; P.A->onread = rclr;"),
      "",
    ],
    ["an effect in the type", uses("sw = rw;"), uses("sw = rw; onwrite = woclr;"), "r_t × 3"],
    ["an access in the type", uses("sw = rw;"), uses("sw = r;"), "r_t × 3"],
  ])("%s", (_name, before, now, also) => {
    const result = revertOf(before, now, "SW");
    expect(result).toMatchObject({ also });
    if (typeof result !== "object") return;
    expect(result.text.replaceAll(/\s+/gu, "")).toBe(before.replaceAll(/\s+/gu, ""));
  });
});

const typed = (sw: string) =>
  `field f_t { sw = ${sw}; hw = r; }; ${top("reg { f_t A[8]; } P; reg { f_t B[8]; f_t C[8]; } Q;")}`;

test("a revert reaches each use of a field type, whatever its name", () => {
  expect(revert(typed("rw"), typed("r"), 0, 0)).toMatchObject({
    also: "f_t × 3",
    text: typed("rw"),
  });
});

test("a field that cannot come back tells which one has its bits", () => {
  const now = fields("A[0:0]", "C[7:3]");
  expect(revertOf(fields("A[0:0]", "B[4:4]"), now, "Removed")).toBe("Overlaps C");
});

const withMore = (more: string) => `field { sw = rw; hw = r; ${more} } A;`;

test("the reason is the one of the type if a use cannot have the value alone", () => {
  const type = `reg r_t { ${withMore("")} }; ${top("r_t TX @ 0; r_t RX @ 4;")}`;
  const before = pair(withMore("paritycheck;"), withMore(""));
  expect(revertOf(before, type, "paritycheck")).toBe("Also changes RX");
});

test("a value that follows from another one has no revert of its own", () => {
  const [before, now] = ["intr;", ""].map((more) => top(`${inline(`field { ${more} } A;`)}R;`));
  expect(revertOf(before ?? "", now ?? "", "intr")).toHaveProperty("text");
  expect(revertOf(before ?? "", now ?? "", "stickybit")).toBeUndefined();
});

describe("a register that moves back takes with it", () => {
  const wide = `reg { regwidth = 64; ${FIELD} A; } `;
  const one = inline(bit(""));
  test.each<[string, string, string, string]>([
    [
      "only what moved with it, and not what another change moved",
      top(`${one} R0 @ 0; ${one} R1; ${wide} R2;`),
      top(`${one} R0 @ 4; ${one} R1[2]; ${wide} R2;`),
      "+ R1",
    ],
    [
      "the array around it, and what follows that",
      top(`regfile { ${one} A @ 0; ${one} B @ 4; } G[2]; ${one} Z;`),
      top(`regfile { ${one} A @ 0; ${one} B @ 12; } G[2]; ${one} Z;`),
      "+ G, Z",
    ],
    [
      "what moved by another distance, because of its alignment",
      top(`${one} R0 @ 0; ${wide} R1; ${one} R2;`),
      top(`${one} R0 @ 12; ${wide} R1; ${one} R2;`),
      "+ R1, R2",
    ],
  ])("%s", (_name, before, now, also) => {
    expect(revertOf(before, now, "Address")).toMatchObject({ also });
  });
});

describe("the bits of a field that follow the ones before it", () => {
  test.each<[string, string, string, string]>([
    ["and take back their difference", fields("A[4]", "B[4]"), fields("A[8]", "B[4]"), "+ B"],
    [
      "up to the next one with a range",
      fields("A[4]", "B[4]", "C", "D[31:28]", "E[27:24]"),
      fields("A[8]", "B[4]", "C", "D[31:28]", "E[23:20]"),
      "+ B, C",
    ],
    [
      "also with bit 0 at the left",
      top(`msb0; ${inline(`${FIELD} A[4]; ${FIELD} B[4];`)}R;`),
      top(`msb0; ${inline(`${FIELD} A[8]; ${FIELD} B[4];`)}R;`),
      "+ B",
    ],
    ["but only behind it", fields("A[4]", "B[4]"), fields("A[4]", "B[8]"), ""],
    ["but not with a range", fields("A[3:0]", "B[15:8]"), fields("A[7:0]", "B[15:8]"), ""],
  ])("move %s", (_name, before, now, also) => {
    expect(revert(before, now, 0, 0)).toMatchObject({ also });
  });

  test("move without a word if nothing told it", () => {
    const [before, now] = [fields("A[4]", "B[4]"), fields("A[8]", "B[4]")];
    const result = revert(before, now, 0, 0, ["A"]);
    expect(result).toBe("Also changes B");
  });
});

function textAfter(text: string, all: readonly Step[]) {
  let last = text;
  for (const step of all) {
    const next = stepped(last, step);
    if (comparedIn(startReader().answer, START, next)) last = next;
  }
  return last;
}

/** The nodes that a change of the text gives another value, and the names of the fields. */
function changedIn(before: string, now: string) {
  const comparison = comparedIn(startReader().answer, before, now);
  const rows = Array.from({ length: comparison?.size ?? 0 }, (_, row) => comparison?.row(row));
  const there = rows.flatMap((row) => (row && row.before >= 0 ? [row] : []));
  return {
    nodes: there.map((row) => comparison?.before.path(row.before) ?? ""),
    fields: there
      .filter(({ after }) => after >= 0)
      .flatMap((row) =>
        row.differences.flatMap((one) => {
          const former =
            one.before < 0 ? undefined : comparison?.before.field(row.before, one.before);
          const field = (former ?? comparison?.fieldOf(row, one))?.name.split("[")[0];
          return field === undefined ? [] : `${comparison?.before.path(row.before)}.${field}`;
        }),
      ),
  };
}

function placed(rows: readonly (readonly string[])[]) {
  return rows.flatMap((keys, row) => keys.map((key, index) => ({ key, row, index })));
}

test("a revert takes its difference away, brings no other value, and changes what the page told", () => {
  let done = 0;
  const checked = assert(
    property(steps(0, 4), steps(1, 5), (older, newer) => {
      const before = textAfter(START, older);
      const now = textAfter(before, newer);
      const comparison = comparedIn(startReader().answer, before, now);
      const rows = comparison ? toldBy(comparison) : [];
      const told = rows.flat();
      const all = placed(rows);
      for (const { key, row, index } of all) {
        // The page shows no control for it.
        if (!comparison?.revertOf(row, index)) continue;
        const result = revert(before, now, row, index);
        if (typeof result !== "object") {
          // The page shows this reason, so it is never empty.
          expect(result).toMatch(/^[A-Z]/u);
          continue;
        }
        done += 1;
        const next = comparedIn(startReader().answer, before, result.text);
        expect(next).toBeDefined();
        const left = next ? toldBy(next).flat() : [];
        // What is new belongs to a node that was there.
        const isLone = /^\S+ (?:Added|Removed) -1 /u.test(key);
        const { nodes: changed, fields: values } = changedIn(now, result.text);
        expect(values.filter((name) => !result.fields.includes(name))).toEqual([]);
        expect(changed.filter((path) => !result.nodes.includes(path))).toEqual([]);
        if (!isLone) expect(result.nodes.filter((path) => !changed.includes(path))).toEqual([]);
        expect(left).not.toContain(key);
        expect(left.filter((one) => !told.includes(one))).toEqual([]);
      }
    }),
    {
      numRuns: Number(process.env["RUNS"] ?? 8),
      // Few random texts can have no revert at all.
      examples: [[[], [{ step: "digit", at: 0, other: 6 }]]],
    },
  );
  expect(done).toBeGreaterThan(0);
  return checked;
});
