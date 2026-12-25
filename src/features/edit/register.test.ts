import { expect, test } from "bun:test";
import { nodeNamed, sheetOf } from "../../../tests/support/sheet.ts";
import { trialOf } from "./register.ts";

const FIELD = "field { sw = rw; hw = r; }";

test("new bits stay in the register, clear of other fields and wide enough for the reset", async () => {
  const sheet = await sheetOf(
    `addrmap top { reg { ${FIELD} HIGH[11:8] = 0xA; ${FIELD} LOW[3:0] = 0x3; } R; };`,
  );
  const node = nodeNamed(sheet, "R");
  const register = { node, name: "R", address: 0n, fields: sheet.fields(node) };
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
