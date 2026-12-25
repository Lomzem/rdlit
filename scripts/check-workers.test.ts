import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { problemsOf } from "./check-workers.ts";

const directory = mkdtempSync(join(tmpdir(), "rdlit-workers-"));
afterAll(() => rmSync(directory, { recursive: true }));

const RULE = "/*\n  X-Other: 1\n\n/_app/immutable/workers/*\n  Content-Security-Policy: ";
const START =
  "new Worker(new URL(new URL(`../workers/one.js`,import.meta.url).href,import.meta.url))";
const good = {
  _headers: `${RULE}default-src 'none'; connect-src 'none'\n`,
  "_app/immutable/nodes/page.js": START,
  "_app/immutable/workers/one.js": "postMessage(1)",
};

async function countIn(name: string, files: Readonly<Record<string, string>>) {
  const build = join(directory, name);
  for (const [path, content] of Object.entries(files)) await Bun.write(join(build, path), content);
  return (await problemsOf(build)).length;
}

test("finds a Worker that can use the network", async () => {
  expect(await countIn("good", good)).toBe(0);
  const wasm = `${RULE}default-src 'none'; script-src 'wasm-unsafe-eval'\n`;
  expect(await countIn("wasm", { ...good, _headers: wasm })).toBe(0);
  const planted: Record<string, string>[] = [
    { _headers: "/*\n  Content-Security-Policy: connect-src 'none'\n" },
    { _headers: `${RULE}default-src 'none'; connect-src 'self'\n` },
    { _headers: `${RULE.replace("Content-Security-Policy", "X-Policy")}connect-src 'none'\n` },
    { "_app/immutable/nodes/page.js": START.replace("../workers", "../assets") },
    { "_app/immutable/nodes/page.js": "new Worker(url)" },
    { "_app/immutable/workers/one.js": "await fetch(url)" },
    { "_app/immutable/workers/chunks/two.js": "`${url}/info/refs`" },
  ];
  for (const [index, files] of planted.entries()) {
    expect(await countIn(String(index), { ...good, ...files }), String(index)).toBe(1);
  }
});
