import { expect, test } from "bun:test";
import { nodeNamed, sheetOf } from "../../../tests/support/sheet.ts";

const F = "field { sw = rw; }";

test.each([
  ["a default from a macro", "\n`define W default regwidth = 64;\n`W", 64],
  ["a number from a macro", "\n`define W 16\ndefault regwidth = `W;", 16],
  ["a part that does not count", "\n`ifdef NO\ndefault regwidth = 64;\n`endif\n", 32],
])("a new register gets its width from %s", async (_name, part, width) => {
  const sheet = await sheetOf(`addrmap top { ${part} regfile { reg { ${F} F; } A; } G; };`);
  expect([-1, nodeNamed(sheet, "G")].map((around) => sheet.newRegister(around).width)).toEqual([
    width,
    width,
  ]);
});

test("the text gives a stride also from a macro", async () => {
  const sheet = await sheetOf(
    `addrmap top {\n\`define S += 4\nreg { ${F} F; } A[2] \`S; reg { ${F} F; } B[2] /* += 8 */; };`,
  );
  expect(["A", "B"].map((name) => sheet.isStrided(nodeNamed(sheet, name)))).toEqual([true, false]);
});
