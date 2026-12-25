import { describe, expect, test } from "bun:test";
import { assert, property } from "fast-check";
import { Comparison } from "./comparison.ts";
import { START, stepped, steps, type Step } from "./random-text.ts";
import { startReader, type Request } from "./reader.ts";
import { Sheet } from "./sheet.ts";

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
    return differences.map(({ label, before: from, after: to }) => {
      const field = from < 0 && to >= 0 ? comparison.after.field(after, to).name : from;
      return [before < 0 ? name.split(".").at(-1) : before, label, field].join(" ");
    });
  });
}

/** Asks for a revert as the page does. */
function revert(before: string, now: string, row: number, difference: number) {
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
  const result = answer({ ...known, changes: [], edits: [{ ...edit, at }] });
  if ("refused" in result) return result.refused;
  if ("base" in result) return undefined;
  const changes = result.changes ?? [];
  return {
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

test("a revert that also changes another use of the type names it", () => {
  const map = (reset: number, more = "") =>
    `reg r_t { ${FIELD} A[8] = ${reset}; }; addrmap top { r_t P @ 0; r_t Q @ 4; ${more} };`;
  expect(revert(map(1), map(2, "Q.A->reset = 1;"), 0, 0)).toHaveProperty("text");
  expect(revert(map(1, "P.A->reset = 2;"), map(1), 0, 0)).toHaveProperty("text");
  const one = `reg r_t #(longint V = 1) { ${FIELD} A[8] = V; }; addrmap top { r_t #(.V(2)) P; r_t Q; };`;
  expect(revert(one, one.replace("#(.V(2)) ", ""), 0, 0)).toBe("Also changes Q");
});

function textAfter(text: string, all: readonly Step[]) {
  let last = text;
  for (const step of all) {
    const next = stepped(last, step);
    if (comparedIn(startReader().answer, START, next)) last = next;
  }
  return last;
}

function placed(rows: readonly (readonly string[])[]) {
  return rows.flatMap((keys, row) => keys.map((key, index) => ({ key, row, index })));
}

/** What is not in the first list. A lost thing can come back with another name, and differs in that. */
function newIn(left: readonly string[], told: readonly string[]) {
  return left.filter(
    (key) => !told.includes(key) && !told.includes(key.replace(/ \w+ /u, " Removed ")),
  );
}

test("a revert takes its difference away and brings no other one, or tells why not", () => {
  const refusals: string[] = [];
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
        const result = revert(before, now, row, index);
        if (typeof result !== "object") {
          refusals.push(`${result} · ${key}`);
          continue;
        }
        done += 1;
        const next = comparedIn(startReader().answer, before, result.text);
        expect(next).toBeDefined();
        const left = next ? toldBy(next).flat() : [];
        expect(left).not.toContain(key);
        expect(newIn(left, told)).toEqual([]);
      }
    }),
    { numRuns: Number(process.env["RUNS"] ?? 8) },
  );
  expect(done).toBeGreaterThan(refusals.length);
  return checked;
});
