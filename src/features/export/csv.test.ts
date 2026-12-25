import { expect, test } from "bun:test";
import { openSource } from "@lomzem/rdl";
import { MOST_ROWS, toCsv } from "./csv.ts";

function mapOf(text: string) {
  const opened = openSource(text);
  if (!opened.ok) return expect.unreachable(opened.error.message);
  const analyzed = opened.value.analyze(opened.value.configurations[0]?.id ?? "");
  if (!analyzed.ok || analyzed.value.status !== "valid") return expect.unreachable("not valid");
  return analyzed.value.map;
}

function rowsOf(text: string) {
  return toCsv(mapOf(text))?.split("\r\n").slice(1, -1);
}

const FIELD = "field { sw = rw; hw = r; } v[8] = 0;";

test("each element of an array has its rows, in the order of the addresses", () => {
  const text = `addrmap top {
    regfile { reg { ${FIELD} } C[2] += 0x10; } P[2] @ 0x100 += 0x40;
    mem { mementries = 2; memwidth = 32; reg { ${FIELD} } entry[2]; } external M @ 0x40;
    reg { ${FIELD} } GRID[2][2] @ 0x0;
  };`;
  expect(rowsOf(text)?.map((row) => row.split(",").slice(0, 2).join(" "))).toEqual([
    "GRID[0][0] 0x0",
    "GRID[0][1] 0x4",
    "GRID[1][0] 0x8",
    "GRID[1][1] 0xC",
    "M.entry[0] 0x40",
    "M.entry[1] 0x44",
    "P[0].C[0] 0x100",
    "P[0].C[1] 0x110",
    "P[1].C[0] 0x140",
    "P[1].C[1] 0x150",
  ]);
});

test("the values are the ones of the map: the bits of the text, the access codes and the resets", () => {
  const text = `addrmap top { msb0; default hw = r;
    signal {} rst;
    reg {
      field { sw = rw; onwrite = woset; onread = rclr; } a[0:7] = 0xAB;
      field { sw = r; hw = w; reset = rst; } b[8:8];
      field { sw = r; } c[9:9];
    } R @ 0xFFFFFFFF0;
  };`;
  expect(rowsOf(text)).toEqual([
    "R,0xFFFFFFFF0,a,0:7,w1src,r,0xAB",
    "R,0xFFFFFFFF0,b,8,r,w,rst",
    "R,0xFFFFFFFF0,c,9,r,r,",
  ]);
});

test("a table with more rows than a spreadsheet takes is refused, not cut", () => {
  expect(rowsOf(`addrmap top { reg { ${FIELD} } R[${MOST_ROWS + 1}]; };`)).toBeUndefined();
  expect(rowsOf(`addrmap top { reg { ${FIELD} } R[1000]; };`)).toHaveLength(1000);
});

test("a huge array without a field has no rows and takes no time", () => {
  const map = mapOf(`addrmap top {
    external mem { mementries = 4; memwidth = 32; } NONE[0x40000000] @ 0x0 += 0x10;
    reg { ${FIELD} } R @ 0x900000000000;
  };`);
  const start = performance.now();
  expect(toCsv(map)?.split("\r\n").slice(1)).toEqual(["R,0x900000000000,v,7:0,rw,r,0x0", ""]);
  expect(performance.now() - start).toBeLessThan(500);
});
