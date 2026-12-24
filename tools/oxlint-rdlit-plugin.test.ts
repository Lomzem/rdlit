import { afterAll, beforeAll, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Schema } from "effect";

const root = resolve(import.meta.dirname, "..");
const boundary = "rdlit(feature-boundary)";
const svelte = (script: string) => `<script lang="ts">\n${script}\n</script>\n`;

/** Each file, its source, and the rdlit rules that must report it. */
const fixtures: [file: string, source: string, ...rules: string[]][] = [
  ["src/features/a/index.ts", 'export { a } from "./internal.ts";'],
  ["src/features/a/internal.ts", "export const a = 1;"],
  ["src/features/b/alias.ts", 'export { a } from "#features/a";'],
  ["src/features/b/relative.ts", 'export { a } from "../a/index.ts";'],
  ["src/features/b/shared.ts", 'export { cn } from "#lib/utils.ts";'],
  ["src/routes/+page.svelte", svelte('import { a } from "#features/a";')],

  ["src/features/b/static.ts", 'import { a } from "../a/internal.ts";', boundary],
  ["src/features/b/deep-alias.ts", 'import { a } from "#features/a/internal.ts";', boundary],
  ["src/features/b/nested.ts", 'import { a } from "../a/deep/index.ts";', boundary],
  ["src/features/b/named.ts", 'export { a } from "../a/internal.ts";', boundary],
  ["src/features/b/all.ts", 'export * from "../a/internal.ts";', boundary],
  ["src/features/b/dynamic.ts", 'export const a = import("../a/internal.ts");', boundary],
  ["src/features/b/type.ts", 'export type A = import("../a/internal.ts").A;', boundary],
  ["src/features/b/bad.svelte", svelte('import { a } from "../a/internal.ts";'), boundary],
  ["src/routes/deep/+page.svelte", svelte('import "#features/a/a.svelte";'), boundary],
  ["tests/deep.ts", 'import { a } from "../src/features/a/internal.ts";', boundary],
  ["src/lib/upward.ts", 'export { a } from "#features/a";', boundary],
  ["src/features/flat.ts", "export const flat = 1;", boundary],
  ["src/helpers/stray.ts", "export const stray = 1;", boundary],

  ["src/features/c/try.ts", "try { f(); } catch { g(); }", "rdlit(no-try)"],
  ["src/features/c/throw.ts", "throw new Error();", "rdlit(no-throw)"],
  ["scripts/throw.ts", "throw new Error();"],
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

  const oxlint = join(root, "node_modules/.bin/oxlint");
  const run = Bun.spawnSync([oxlint, "--format=json"], { cwd: workspace });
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
