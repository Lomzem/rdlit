import { expect, test } from "bun:test";
import {
  array,
  assert,
  constantFrom,
  nat,
  option,
  property,
  record,
  type Arbitrary,
} from "fast-check";
import { Layout } from "./layout.ts";
import { startReader } from "./reader.ts";
import { Sheet } from "./sheet.ts";

interface Part {
  readonly kind: "reg" | "regfile";
  readonly width: number;
  readonly count: number;
  readonly address: number | undefined;
  readonly stride: number | undefined;
  readonly alignment: string;
  readonly inside: readonly Part[];
}

const own = {
  width: constantFrom(16, 32, 32, 64, 128),
  count: constantFrom(1, 1, 1, 2, 3),
  address: option(nat(12), { nil: undefined, freq: 2 }),
  stride: option(nat(3), { nil: undefined, freq: 3 }),
  alignment: constantFrom("", "", "", " %= 0x20", " %= 8'h10", " /* @ %= 64 */"),
};
const registers: Arbitrary<Part> = record({
  kind: constantFrom("reg"),
  ...own,
  inside: constantFrom<readonly Part[]>([]),
});
const files = (inside: Arbitrary<Part>): Arbitrary<Part> =>
  record({
    kind: constantFrom("regfile"),
    ...own,
    inside: array(inside, { minLength: 1, maxLength: 3 }),
  });
const parts = (inside: Arbitrary<Part>) => array(inside, { minLength: 2, maxLength: 5 });
const maps = record({
  mode: constantFrom("", "", "addressing = compact;", "addressing = fullalign;", "alignment = 16;"),
  all: record({
    registers: parts(registers),
    files: parts(files(registers)),
    deep: parts(files(files(registers))),
  }),
  order: array(nat(), { minLength: 4, maxLength: 9 }),
  at: nat(),
  to: option(nat(40), { nil: undefined, freq: 4 }),
});

/** The parts in the order of the text, each with a name. */
function textOf(
  part: Part,
  name: string,
  next: { number: number; changed: number; to: number | undefined },
): string {
  const number = next.number++;
  /** Enough for all that stands inside, so that most of the maps have no overlap. */
  const room = 0x40000 >> (3 * (name.split("_").length - 1));
  const start = Number(name.split(/\D/u).at(-1)) * room;
  const given = part.address === undefined ? undefined : start + part.address * 32;
  const address = number === next.changed ? next.to : given;
  const inside = part.inside.map((one, index) => textOf(one, `${name}_${index}`, next)).join(" ");
  const body =
    part.kind === "reg" ? `regwidth = ${part.width}; accesswidth = 16; field {} f;` : inside;
  const dimensions = part.count > 1 ? `[${part.count}]` : "";
  const place = address === undefined ? "" : ` @ ${address}`;
  const stride =
    part.count > 1 && part.stride !== undefined
      ? ` += ${(part.kind === "reg" ? 16 : room / 4) * (part.stride + 1)}`
      : "";
  // An address and an alignment exclude each other, and an edit writes none.
  return `${part.kind} { ${body} } ${name}${dimensions}${place}${stride}${place === "" && part.address === undefined ? part.alignment : ""};`;
}

function sheetOf(text: string) {
  const answer = startReader().answer({
    map: undefined,
    bases: [],
    number: 1,
    partial: false,
    text,
  });
  return "shown" in answer && answer.shown ? new Sheet(answer.shown.columns) : undefined;
}

test("the page puts each node where the library puts it after an edit", () => {
  let [checked, moves, clashes] = [0, 0, 0];
  const compared = assert(
    property(maps, ({ mode, all, order, at, to }) => {
      const pool = [...all.registers, ...all.files, ...all.deep];
      const chosen = order
        .map((place) => pool[place % pool.length])
        .filter((part) => part !== undefined);
      const written = (changed: number, target: number | undefined) => {
        const next = { number: 0, changed, to: target };
        const inside = chosen.map((part, index) => textOf(part, `N${index}`, next)).join("\n");
        return `addrmap top { ${mode}\n${inside}\n};`;
      };
      const before = sheetOf(written(-1, undefined));
      if (!before) return;
      const node = at % before.size;
      const target = to === undefined ? undefined : Number(before.offset(node) & ~0xffn) + to * 16;
      const after = sheetOf(written(node, target));
      const layout = new Layout(before, {
        offsets: new Map([[node, target === undefined ? undefined : BigInt(target)]]),
      });
      // The library gives no map if two registers overlap.
      const isClash = layout.clashIn(before.parent(node)) !== undefined;
      clashes += Number(isClash);
      expect([written(node, target), isClash && after !== undefined]).toContain(false);
      if (!after) return;
      checked += 1;
      moves += layout.runs.reduce((sum, { count }) => sum + count, 0);
      for (let one = 0; one < before.size; one += 1) {
        const name = `${before.path(one)} of ${written(-1, undefined)}\n${written(node, target)}`;
        expect([name, layout.offset(one)]).toEqual([name, after.offset(one)]);
        const isStretched = before.count(one) > 1 && before.stride(one) !== after.stride(one);
        expect([name, layout.stretched.has(one)]).toEqual([name, isStretched]);
      }
    }),
    { numRuns: Number(process.env["RUNS"] ?? 200) },
  );
  if (process.env["RUNS"]) console.log({ checked, moves, clashes });
  expect(checked).toBeGreaterThan(80);
  expect(moves).toBeGreaterThan(checked / 2);
  if (process.env["RUNS"]) expect(clashes).toBeGreaterThan(0);
  return compared;
});
