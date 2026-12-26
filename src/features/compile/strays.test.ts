import { expect, test } from "bun:test";
import { edited } from "../../../tests/support/edited.ts";
import type { Told } from "./layout.ts";

const REG = "reg { field { sw = rw; } f; }";
const GROUP = `addrmap top { regfile { ${REG} A; ${REG} B; } G[4]; ${REG} Y; ${REG} Z; };`;
const G = { path: "G", stride: 0x10n };
const YZ = { path: "Y", count: 2, distance: 0x20n };

const cases: readonly (readonly [string, readonly Told[], string])[] = [
  ["all is told", [G, YZ], ""],
  ["nothing is told", [], "Also moves G"],
  ["no stride", [YZ], "Also moves G"],
  ["another stride", [{ ...G, stride: 0xcn }, YZ], "Also moves G"],
  ["too few", [G, { ...YZ, count: 1 }], "Also moves Z"],
  ["too many", [G, { ...YZ, count: 2 }, { path: "G.A", count: 1, distance: 4n }], "A stays"],
  ["a stride that stays", [G, YZ, { path: "Y", stride: 8n }], "Y stays"],
  ["another distance", [G, { ...YZ, distance: 0x10n }], "Moves Y to 0x0000_0040"],
];

test.each(cases)("the Worker compares the map with what the page tells: %s", async (...given) => {
  const [, also, refusal] = given;
  const result = await edited(GROUP, (sheet, declared) => {
    const at = declared({ node: sheet.nodeAt("G.B"), field: -1 });
    return [{ kind: "offset", at, offset: 0xcn, also }];
  });
  expect(result.refusal).toBe(refusal);
});

test("the Worker knows where a register goes behind something absent", async () => {
  const absent = "reg { ispresent = false; field { sw = rw; } f; } X;";
  const text = `addrmap top { ${REG} A; ${absent} ${REG} R @ 0x40; ${REG} S; };`;
  const result = await edited(text, (sheet, declared) => {
    const at = declared({ node: sheet.nodeAt("R"), field: -1 });
    return [{ kind: "offset", at, offset: undefined, follows: 4n, also: [] }];
  });
  expect(result.refusal).toBe("Moves R to 0x0000_0008");
});

test("the Worker refuses to remove an address if the register goes elsewhere", async () => {
  const text = `addrmap top { ${REG} A; ${REG} R @ 0x40; };`;
  const remove = (address: bigint) =>
    edited(text, (sheet, declared) => {
      const at = declared({ node: sheet.nodeAt("R"), field: -1 });
      return [{ kind: "offset", at, offset: undefined, follows: 4n, address, also: [] }];
    });
  expect((await remove(0x8n)).refusal).toBe("Moves R to 0x0000_0004");
  expect((await remove(0x4n)).refusal).toBe("");
});

test("the Worker refuses a name that the page tells and that does not move", async () => {
  const absent = "reg { regwidth = 16; ispresent = false; field { sw = rw; } f; } X @ 2;";
  const text = `addrmap top { reg { regwidth = 16; field { sw = rw; } f; } A; ${absent} ${REG} R; };`;
  const result = await edited(text, (sheet, declared) => {
    const at = declared({ node: sheet.nodeAt("A"), field: -1 });
    const also = [{ path: "R", count: 1, distance: 0x10n }];
    return [{ kind: "offset", at, offset: 0x10n, also }];
  });
  expect(result.refusal).toBe("R stays");
});

test.each([
  [-2n, ""],
  [-1n, "Moves G to bit 0"],
])("the Worker compares the bits of a field that moves by %s", async (distance, refusal) => {
  const text = "addrmap top { reg { field {} F[2]; field {} G[2]; } A; };";
  const result = await edited(text, (sheet, declared) => {
    const field = sheet.fields(0).findIndex(({ name }) => name.startsWith("F"));
    const also = [{ path: "A.G", count: 1, distance }];
    return [{ kind: "delete", at: declared({ node: 0, field }), also }];
  });
  expect(result.refusal).toBe(refusal);
});
