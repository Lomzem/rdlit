import { expect, test } from "bun:test";
import { assert, asyncProperty, nat } from "fast-check";
import { textOf } from "#features/compile";
import {
  expectKnown,
  expectTold,
  near,
  usesOf,
  withMaps,
  type ElementOf,
  type ReadMap,
  type Told,
} from "../../../tests/support/edits.ts";
import { LIMIT, maps, mapText, RUNS } from "../../../tests/support/maps.ts";
import { registersOf } from "../../../tests/support/sheet.ts";
import { addressText } from "./numbers.ts";
import { trialOf } from "./register.ts";

/** What the page makes of an address in the box, or its error. */
function typed(read: ReadMap, node: number, elementOf: ElementOf, text: string): Told | string {
  const { sheet, declared } = read;
  const address = sheet.addressIn(node, elementOf);
  const register = { node, name: sheet.name(node), address, elementOf, fields: [] };
  const trial = trialOf(sheet, register, { field: -1, key: "address" }, text);
  if (trial.error !== undefined) return trial.error;
  if (trial.assignment?.kind !== "offset") return "Same";
  return {
    edits: [{ ...trial.assignment, at: declared(node) }],
    also: { label: trial.also ?? [], told: trial.assignment.also ?? [] },
    own: usesOf(sheet, [node]),
    path: sheet.path(node),
    address: trial.register.address,
  };
}

/** The address in a refusal is one that the user can have. */
function checkNext(read: ReadMap, node: number, elementOf: ElementOf, error: string) {
  const [, next] = /^(?:Next|Min) (.*)$/u.exec(error) ?? [];
  const again = next === undefined ? "" : typed(read, node, elementOf, next);
  if (typeof again === "string") expect(again).not.toMatch(/^(?:Next|Min) /u);
}

test(
  "the user gets the address on the page, and nothing moves that the page does not tell",
  async () => {
    let done = 0;
    await withMaps(async (readMap) => {
      const holds = asyncProperty(maps, nat(), nat(7), nat(60), async (map, at, element, value) => {
        const text = mapText(map);
        const read = await readMap(text);
        if (!read) return;
        const { sheet } = read;
        const registers = registersOf(sheet);
        const node = registers[at % registers.length] ?? 0;
        const elementOf = (container: number) => (element + container) % sheet.count(container);
        const address = near(sheet, node, elementOf, value);
        const told = typed(read, node, elementOf, value > 50 ? "" : addressText(address));
        if (typeof told === "string") {
          checkNext(read, node, elementOf, told);
          return;
        }
        const after = await read.edit(told.edits);
        if (typeof after === "string") {
          expectKnown(after, text);
          return;
        }
        done += 1;
        expectTold(sheet, after, told, elementOf);
      });
      await assert(holds, RUNS);
    });
    expect(done).toBeGreaterThan(20);
  },
  LIMIT,
);

const REG = "reg { field { sw = rw; } f; }";
const SMALL = "reg { regwidth = 16; accesswidth = 8; field { sw = rw; } f; }";
const BYTE = "reg { regwidth = 8; field { sw = rw; } f; }";
const GROUP = `regfile { ${REG} A; ${REG} B; } G[4]`;
const PAIR = `regfile { ${REG} A; ${REG} B; }`;
/** The text of a map can take the place of a node from here. */
const MACROS = `\`define SIZE 64
\`define ALIGN(n) %= n
\`define AT(a) @ a
\`define STEP(n) += n
`;
const ABSENT = "reg { ispresent = false; field { sw = rw; } f; } X;";
const MEMORY = `external mem { mementries = 4; memwidth = 32; ${REG} A; ${REG} B; } M;`;

/** A node, the open element, the address, and what moves with it or the error. */
const cases: readonly (readonly [string, string, string, number, string, string])[] = [
  ["no address in an open element", `${GROUP}; ${REG} Z;`, "G.B", 2, "1C", "Next 0x0000_0020"],
  ["an open element", `${GROUP}; ${REG} Z;`, "G.B", 2, "20", "+ G, Z"],
  ["an open element with a stride", `${GROUP} += 0x10;`, "G.B", 2, "28", ""],
  [
    "elements in elements",
    `regfile { ${GROUP}; ${REG} C; } H[3]; ${REG} Z;`,
    "H.G.B",
    1,
    "48",
    "+ H, G, 2 more",
  ],
  [
    "accesswidth if compact",
    `addressing = compact; ${SMALL} A; ${BYTE} B; ${SMALL} C;`,
    "A",
    0,
    "2",
    "+ B, C",
  ],
  [
    "a map in a map",
    `alignment = 16; ${REG} A; addrmap { ${REG} B; ${REG} C; ${REG} D; } M;`,
    "M.B",
    0,
    "14",
    "+ C, D",
  ],
  ["an alignment", `alignment = 16; ${REG} A; ${REG} B;`, "A", 0, "24", "Align to 16 bytes"],
  [
    "a bridge",
    `bridge; addrmap { ${REG} A; ${REG} B; } X; addrmap { ${REG} C; } Y;`,
    "X.A",
    0,
    "10",
    "+ B",
  ],
  ["a memory", `${MEMORY} ${REG} Z;`, "M.A", 0, "8", "+ B"],
  ["the end of a memory", MEMORY, "M.A", 0, "C", "Outside M"],
  [
    "a container that grows onto a register",
    `regfile { ${REG} A; ${REG} B; } G; ${REG} Z @ 8;`,
    "G.B",
    0,
    "8",
    "G overlaps Z",
  ],
  [
    "elements that grow onto each other",
    `regfile { ${REG} A; ${REG} B; } G[4] += 8;`,
    "G.B",
    1,
    "10",
    "Elements overlap",
  ],
  ["%= with a width", `${PAIR} G; ${PAIR} H %= 8'd64;`, "H.B", 0, "50", ""],
  ["%= in brackets", `${PAIR} G; ${PAIR} H %= (64);`, "H.B", 0, "50", ""],
  ["%= with a number from a macro", `${PAIR} G; ${PAIR} H %= \`SIZE;`, "H.B", 0, "50", ""],
  ["%= from a macro", `${PAIR} G; ${PAIR} H \`ALIGN(64);`, "H.B", 0, "50", ""],
  ["%= behind it", `${REG} A; ${REG} B \`ALIGN(16);`, "A", 0, "10", "+ B"],
  ["@ from a macro behind it", `${REG} A; ${REG} B \`AT(0x40); ${REG} C;`, "A", 0, "10", ""],
  [
    "@ from a macro at the place",
    `${REG} A; ${REG} B \`AT(0x40); ${REG} C @ 0x20;`,
    "A",
    0,
    "40",
    "In use",
  ],
  ["+= from a macro", `${PAIR} G[2] \`STEP(0x10);`, "G.B", 1, "18", ""],
  ["something absent", `${REG} A; ${ABSENT} ${REG} R;`, "A", 0, "10", "Hidden before R"],
];

test("the page knows the rules of each container", () =>
  withMaps(async (readMap) => {
    for (const [name, body, path, element, text, wanted] of cases) {
      const read = await readMap(`${MACROS}addrmap top { ${body} };`);
      if (!read) {
        expect(name).toBe("a valid text");
        return;
      }
      const { sheet } = read;
      const elementOf = (container: number) => Math.min(element, sheet.count(container) - 1);
      const told = typed(read, sheet.nodeAt(path), elementOf, text);
      const label = typeof told === "string" ? told : textOf(told.also.label);
      expect(`${name}: ${label}`).toBe(`${name}: ${wanted}`);
      if (typeof told === "string") continue;
      expect(told.address).toBe(BigInt(`0x${text}`));
      const after = await read.edit(told.edits);
      expect(typeof after === "string" ? after : "").toBe("");
      if (typeof after !== "string") expectTold(sheet, after, told, elementOf);
    }
  }));
