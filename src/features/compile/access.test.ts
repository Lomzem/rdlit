import { expect, test } from "bun:test";
import { sheetOf } from "../../../tests/support/sheet.ts";
import { softwareOf } from "./access.ts";

const WRITES = [undefined, "woclr", "woset", "wot", "wzc", "wzs", "wzt", "wclr", "wset", "wuser"];
const READS = [undefined, "rclr", "rset", "ruser"];

/** The language allows `ruser` and `wuser` only for an external register. */
function fieldsOf(sw: string) {
  const [reads, writes] = [sw.startsWith("r"), sw.includes("w")];
  return (writes ? WRITES : [undefined]).flatMap((onwrite) =>
    (reads ? READS : [undefined]).map((onread) => ({ sw, onwrite, onread })),
  );
}

test("the code of a field tells its access, its write effect and its read effect", async () => {
  const all = ["rw", "r", "w", "rw1", "w1"].flatMap(fieldsOf);
  const registers = all.map(({ sw, onwrite, onread }, index) => {
    const effects = [onwrite && `onwrite = ${onwrite};`, onread && `onread = ${onread};`];
    return `external reg { field { sw = ${sw}; ${effects.filter(Boolean).join(" ")} } F; } R${index};`;
  });
  const sheet = await sheetOf(`addrmap top { ${registers.join("\n")} };`);
  const codes = all.map((_, node) => sheet.field(node, 0).software);
  expect(new Set(codes).size).toBe(all.length);
  expect(codes.map(softwareOf)).toEqual(all);
});
