import { expect, test } from "bun:test";
import { assert, asyncProperty, nat } from "fast-check";
import { textOf, type MapEdit } from "#features/compile";
import { finish } from "#lib/steps.ts";
import { addressText } from "#features/edit";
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
import { firstAddress, parseRegister, planDeletion, planMove } from "./plan.ts";

interface Asked {
  readonly read: ReadMap;
  readonly node: number;
  readonly elementOf: ElementOf;
}

/** What the page makes of a new register behind a node, or its error. */
function added({ read, node, elementOf }: Asked, address: bigint | string): Told | string {
  if (typeof address === "string") return address;
  const { sheet, declared } = read;
  const typed = { name: "NEW", address: addressText(address), elementOf };
  const register = finish(parseRegister(sheet, node, typed));
  if ("wrong" in register) return register.error;
  const { name, offset, width, also } = register;
  const place = { offset, address: register.address };
  const size = width === undefined ? {} : { width };
  const around = sheet.path(sheet.parent(node));
  return {
    edits: [{ kind: "addRegister", at: declared(node), name, ...place, ...size, also: also.told }],
    also,
    own: [],
    path: around === "" ? name : `${around}.${name}`,
    address,
  };
}

function moved({ read, node, elementOf }: Asked, address: bigint): Told | string {
  const { sheet, declared } = read;
  const plan = finish(planMove(sheet, [node], { address, elementOf }));
  if (typeof plan === "string") return plan;
  const { also, offsets, addresses } = plan;
  const edits = [...offsets].map(([one, offset]): MapEdit => {
    const place = { offset, address: addresses.get(one) };
    return { kind: "offset", at: declared(one), ...place, also: also.told };
  });
  return { edits, also, own: usesOf(sheet, offsets.keys()), path: sheet.path(node), address };
}

function deleted({ read, node }: Asked): Told | string {
  const { sheet, declared } = read;
  const plan = planDeletion(sheet, [node]);
  if (typeof plan === "string") return plan;
  if ("last" in plan) return "Last";
  const { also, nodes } = plan;
  const edits = nodes.map((one): MapEdit => {
    return { kind: "delete", at: declared(one), also: also.told };
  });
  return { edits, also, own: usesOf(sheet, nodes), path: sheet.path(node), address: undefined };
}

const WAYS = ["offered", "typed", "move", "delete"] as const;

test(
  "a command does what the page tells, and the first address of a new register is right",
  async () => {
    const seen = new Map<string, number>();
    await withMaps(async (readMap) => {
      const holds = asyncProperty(
        maps,
        nat(),
        nat(7),
        nat(60),
        nat(WAYS.length - 1),
        async (map, at, element, value, chosen) => {
          const text = mapText(map);
          const read = await readMap(text);
          if (!read) return;
          const { sheet } = read;
          const registers = registersOf(sheet);
          const node = registers[at % registers.length] ?? 0;
          const elementOf = (container: number) => (element + container) % sheet.count(container);
          const asked = { read, node, elementOf };
          const address = near(sheet, node, elementOf, value);
          const way = WAYS[chosen] ?? "offered";
          const ways = {
            offered: () => added(asked, firstAddress(sheet, node, elementOf)),
            typed: () => added(asked, address),
            move: () => moved(asked, address),
            delete: () => deleted(asked),
          };
          const told = ways[way]();
          if (typeof told === "string") {
            if (way === "offered") expect(told).toMatch(/^(?:Full|Hidden) /u);
            return;
          }
          const after = await read.edit(told.edits);
          if (typeof after === "string") {
            expectKnown(after, text);
            return;
          }
          seen.set(way, (seen.get(way) ?? 0) + 1);
          expectTold(sheet, after, told, elementOf);
        },
      );
      await assert(holds, RUNS);
    });
    expect([...seen.keys()].toSorted()).toEqual([...WAYS].toSorted());
  },
  LIMIT,
);

const REG = "reg { field { sw = rw; } f; }";
const BYTE = "reg { regwidth = 8; field { sw = rw; } f; }";
const GROUP = `regfile { ${REG} A; ${REG} B; } G[4]`;
const SHARED = `regfile f_t { ${REG} A; ${REG} B; }; f_t P; f_t Q; ${REG} Z;`;
const MEMORY = `external mem { mementries = 4; memwidth = 32; ${REG} A; ${REG} B; } M;`;
const ABSENT = "reg { ispresent = false; field { sw = rw; } f; } X;";

/** A node, the open element, and the first address behind it with what moves, or the error. */
const cases: readonly (readonly [string, string, string, number, string])[] = [
  ["an open element", `${GROUP}; ${REG} Z;`, "G.B", 2, "0x0000_0020 + G, Z"],
  ["an open element with a stride", `${GROUP} += 0x10;`, "G.B", 2, "0x0000_0028"],
  ["a shared container", SHARED, "P.B", 0, "0x0000_0008 + Q, Z"],
  ["its second use", SHARED, "Q.B", 0, "0x0000_0018 + Q, Z"],
  ["an alignment", `alignment = 16; ${REG} A; ${REG} B;`, "A", 0, "0x0000_0020"],
  [
    "a bridge",
    `bridge; addrmap { ${REG} A; } X; addrmap { ${REG} C; } Y;`,
    "X.A",
    0,
    "0x0000_0004",
  ],
  ["a memory", `${MEMORY} ${REG} Z;`, "M.A", 0, "0x0000_0008"],
  ["a full memory", MEMORY.replace("4", "2"), "M.A", 0, "Full · M"],
  [
    "a narrow memory",
    `external mem { mementries = 4; memwidth = 8; ${BYTE} A; } M;`,
    "M.A",
    0,
    "0x0000_0001",
  ],
  ["default regwidth", `default regwidth = 8; ${REG} A;`, "A", 0, "0x0000_0001"],
  ["a width from around", `default regwidth = 64; ${GROUP};`, "G.B", 0, "0x0000_0010 + G"],
  [
    "a width beside it",
    `regfile { default regwidth = 64; ${REG} A; } G; ${REG} Z;`,
    "Z",
    0,
    "0x0000_000C",
  ],
  [
    "a container before a register with an address",
    `regfile { ${REG} A; ${REG} B; } G; ${REG} Z @ 8;`,
    "G.B",
    0,
    "Full · G",
  ],
  [
    "room before the register in a full container",
    `regfile { ${REG} A @ 4; ${REG} B; } G; ${REG} Z @ 0xC;`,
    "G.B",
    0,
    "0x0000_0000",
  ],
  [
    "elements without room",
    `regfile { regfile { ${REG} A; } G[4] += 4; } H[2] @ 0x40 += 0x10;`,
    "H.G.A",
    1,
    "Full · G",
  ],
  [
    "another use with another width",
    `regfile f_t #(longint W = 32) { ${REG} A; reg { regwidth = W; field { sw = rw; } f; } B; };
     f_t P; f_t #(.W(64)) Q @ 0x40;`,
    "P.B",
    0,
    "0x0000_0010",
  ],
  ["a size with something absent", `regfile { ${REG} A; ${ABSENT} } G;`, "G.A", 0, "Hidden in G"],
];

test("a new register follows the rules of its container", () =>
  withMaps(async (readMap) => {
    for (const [name, body, path, element, wanted] of cases) {
      const read = await readMap(`addrmap top { ${body} };`);
      if (!read) {
        expect(name).toBe("a valid text");
        return;
      }
      const { sheet } = read;
      const elementOf = (container: number) => Math.min(element, sheet.count(container) - 1);
      const node = sheet.nodeAt(path);
      const first = firstAddress(sheet, node, elementOf);
      const told = added({ read, node, elementOf }, first);
      const place = typeof first === "string" ? "" : addressText(first);
      const words = typeof told === "string" ? told : `${place} ${textOf(told.also.label)}`.trim();
      expect(`${name}: ${words}`).toBe(`${name}: ${wanted}`);
      if (typeof told === "string") continue;
      const after = await read.edit(told.edits);
      expect(typeof after === "string" ? after : "").toBe("");
      if (typeof after !== "string") expectTold(sheet, after, told, elementOf);
    }
  }));
