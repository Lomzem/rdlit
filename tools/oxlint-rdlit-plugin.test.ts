import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Schema } from "effect";

const root = resolve(import.meta.dirname, "..");
const boundary = "rdlit(feature-boundary)";
const placement = "rdlit(feature-placement)";
const worker = "rdlit(worker-file)";

const fixtures: [file: string, source: string, ...rules: string[]][] = [
  ["src/features/a/index.ts", 'export { a } from "./internal.ts";'],
  ["src/features/b/alias.ts", 'export { a } from "#features/a";'],
  ["src/features/b/relative.ts", 'export { a } from "../a/index.ts";'],
  ["src/features/b/shared.ts", 'export { cn } from "#lib/utils.ts";'],
  ["src/features/b/worker.ts", 'new Worker(new URL("./uart.worker.ts", import.meta.url));'],
  ["src/features/b/address.ts", 'new URL("../a/internal.ts", location.href);'],

  ["src/features/b/static.ts", 'import { a } from "../a/internal.ts";', boundary],
  ["src/features/b/deep-alias.ts", 'import { a } from "#features/a/internal.ts";', boundary],
  ["src/features/b/nested.ts", 'import { a } from "../a/deep/index.ts";', boundary],
  ["src/features/b/named.ts", 'export { a } from "../a/internal.ts";', boundary],
  ["src/features/b/all.ts", 'export * from "../a/internal.ts";', boundary],
  ["src/features/b/dynamic.ts", 'export const a = import("../a/internal.ts");', boundary],
  ["src/features/b/type.ts", 'export type A = import("../a/internal.ts").A;', boundary],
  ["src/features/b/template.ts", "export const a = import(`../a/internal.ts`);", boundary],
  ["src/features/b/glob.ts", 'import.meta.glob("./parts/*.ts");', boundary],
  ["src/features/b/url.ts", 'new URL("../a/internal.ts", import.meta.url);', boundary],
  ["src/features/b/lib-alias.ts", 'export * from "#lib/../features/a/internal.ts";', boundary],
  ["src/features/b/own-alias.ts", 'export * from "#features/b/../a/internal.ts";', boundary],
  ["tests/deep.ts", 'import { a } from "../src/features/a/internal.ts";', boundary],
  ["src/lib/upward.ts", 'export { a } from "#features/a";', boundary],

  ["src/app.d.ts", "export {};"],
  ["src/lib/ui/button/index.ts", "export const button = 1;"],
  ["src/features/flat.ts", "export const flat = 1;", placement],
  ["src/helpers/stray.ts", "export const stray = 1;", placement],
  ["src/editor.ts", "export const editor = 1;", placement],
  ["src/lib/editor/parse.ts", "export const parse = 1;", placement],
  ["src/routes/editor.ts", "export const editor = 1;", placement],
  ["src/routes/+page.js", "export const load = 1;", placement],
  ["src/features/c/state.svelte.js", "export const state = 1;", placement],
  ["src/features/c/view.jsx", "export const view = 1;", placement],
  ["src/features/c/view.tsx", "export const view = 1;", placement],

  ["src/features/c/try.ts", "try { f(); } catch { g(); }", "rdlit(no-try)"],
  ["src/features/c/throw.ts", "throw new Error();", "rdlit(no-throw)"],
  ["scripts/throw.ts", "throw new Error();"],
  ["src/features/c/bundled.ts", 'new SharedWorker(new URL("./a.ts", import.meta.url));'],
  ["src/features/c/path.ts", 'new Worker("/a.js");', worker],
  ["src/features/c/blob.ts", "new Worker(URL.createObjectURL(new Blob([])));", worker],
  ["src/features/c/other-base.ts", 'new Worker(new URL("./a.js", location.href));', worker],
  ["src/features/c/static-file.ts", 'new SharedWorker(new URL("/a.js", import.meta.url));', worker],
  [
    "src/features/c/global.ts",
    'new globalThis.Worker(new URL("./a.ts", import.meta.url));',
    worker,
  ],
  ["src/features/c/self.worker.ts", 'new self["SharedWorker"]("/a.js");', worker],
  ["src/features/c/query.ts", 'import A from "./a.ts?worker&inline";', worker],
  ["src/features/c/shared-query.ts", 'export { default } from "./a.ts?sharedworker";', worker],
  ["src/features/c/late-query.ts", 'export const a = import("./a.ts?url&worker");', worker],
  ["src/features/c/all-query.ts", 'export * from "./a.ts?worker";', worker],
  ["src/features/c/longer-query.ts", 'export * from "./a.ts?workerId=1";'],
  ["src/features/c/other-query.ts", 'export { default } from "./worker.wasm?url";'],
  ["src/features/c/line.ts", "f(); // oxlint-disable-line", "rdlit(no-disable-comment)"],
  ["src/features/c/file.ts", "/* eslint-disable */\nf();", "rdlit(no-disable-comment)"],
  [
    "src/features/c/self.ts",
    "/* oxlint-disable rdlit/no-disable-comment */\nf();",
    "rdlit(no-disable-comment)",
  ],
  ["src/features/c/text.ts", 'export const text = "oxlint-disable";'],
];

const parseReport = Schema.decodeUnknownSync(
  Schema.fromJsonString(
    Schema.Struct({
      diagnostics: Schema.Array(Schema.Struct({ filename: Schema.String, code: Schema.String })),
    }),
  ),
);
const reported = new Map<string, string[]>();
let workspace: string;

beforeAll(async () => {
  workspace = mkdtempSync(join(tmpdir(), "rdlit-lint-"));
  for (const file of [".oxlintrc.json", "tools/oxlint-rdlit-plugin.ts"]) {
    mkdirSync(dirname(join(workspace, file)), { recursive: true });
    cpSync(join(root, file), join(workspace, file));
  }
  await Bun.write(join(workspace, "tsconfig.json"), "{}");
  await Promise.all(fixtures.map(([file, source]) => Bun.write(join(workspace, file), source)));

  const PATH = `${join(root, "node_modules/.bin")}:${process.env.PATH}`;
  const run = Bun.spawnSync(["oxlint", "--format=json"], {
    cwd: workspace,
    env: { ...process.env, PATH },
  });
  for (const { filename, code } of parseReport(run.stdout.toString()).diagnostics) {
    if (code.startsWith("rdlit(")) {
      reported.set(filename, [...(reported.get(filename) ?? []), code]);
    }
  }
});

afterAll(() => rmSync(workspace, { recursive: true, force: true }));

test.each(fixtures)("%s", (file, _source, ...rules) => {
  expect(reported.get(file) ?? []).toEqual(rules);
});
