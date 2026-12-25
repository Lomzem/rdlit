import { expect, test } from "bun:test";
import { openSource, toJson } from "@lomzem/rdl";
import { toJsonFile } from "./json.ts";

function mapOf(text: string) {
  const opened = openSource(text);
  if (!opened.ok) return expect.unreachable(opened.error.message);
  const analyzed = opened.value.analyze(opened.value.configurations[0]?.id ?? "");
  if (!analyzed.ok || analyzed.value.status !== "valid") return expect.unreachable("not valid");
  return analyzed.value.map;
}

const CHIP = `
  enum mode_e { off = 0 { name = "Aus — \\"0\\""; }; on = 1; };
  reg wide_r #(longint unsigned W = 8) { field { sw = rw; hw = r; } v[W] = 0; };
  addrmap chip {
    name = "Chip ☃"; desc = "two
    lines, a [] and a {}
  \\"properties\\": {}";
    default sw = rw; default hw = r;
    signal { activelow; } rst;
    reg { field { encode = mode_e; } mode[2] = 1; field { sw = r; hw = w; reset = rst; } b[9:9]; } Z @ 0x0;
    reg { field {} none[1] = 0; } A[2][3] @ 0x100 += 0x10;
    regfile { wide_r narrow; wide_r #(.W(16)) wide; } P[2] @ 0x400 += 0x40;
    external mem { mementries = 4; memwidth = 32; } EMPTY @ 0x800;
    external mem { mementries = 2; memwidth = 32; reg { field {} v[8]; } entry[2]; } M @ 0x1000;
  };`;

const NESTED = `addrmap top {
  reg { field { sw = rw; } v[8] = 0; } A;
  regfile { reg { field { sw = rw; } v[8] = 0; } B; } G;
};`;

test("the file has the values that the library gives", async () => {
  const map = mapOf(CHIP);
  const text = await toJsonFile(map).text();
  // The names of the keys keep their order too.
  expect(JSON.stringify(JSON.parse(text))).toBe(JSON.stringify(toJson(map)));
  expect(text.endsWith("}\n")).toBe(true);
});

test("each line has the indentation of its depth", async () => {
  const lines = (await toJsonFile(mapOf(NESTED)).text()).trimEnd().split("\n");
  let depth = 0;
  for (const line of lines) {
    if (/^\s*[\]}]/u.test(line)) depth -= 1;
    expect(line.search(/\S/u)).toBe(depth * 2);
    if (/[[{]$/u.test(line)) depth += 1;
  }
  expect(depth).toBe(0);
});

function register(_: unknown, index: number) {
  const text = `€${"é".repeat(index % 7)}`;
  return `reg { desc = "${text}"; field { sw = rw; } v[8] = ${index % 256}; } R${index};`;
}

test("a file of many megabytes loses nothing where its pieces meet", async () => {
  const map = mapOf(`addrmap top { ${Array.from({ length: 1500 }, register).join("\n")} };`);
  const file = toJsonFile(map);
  expect(file.size).toBeGreaterThan(8 * 1024 * 1024);
  expect(Bun.hash(JSON.stringify(await file.json()))).toBe(Bun.hash(JSON.stringify(toJson(map))));
});
