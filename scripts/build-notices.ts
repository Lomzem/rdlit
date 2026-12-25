import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { Schema } from "effect";

const ROOT = join(import.meta.dirname, "..");
const FONTS = join(ROOT, "src/lib/fonts");
/** The project lists them as tools, but parts of them are in the build. The rest of what they need is not. */
const BUILT_IN = ["svelte", "@sveltejs/kit", "devalue", "tailwindcss"];
/** It has the same owner as this project. */
const OWN = "@lomzem/rdl";
const RULE = `\n${"-".repeat(80)}\n\n`;

export const PACKAGE_NOTICES = join(ROOT, "static/package-notices.txt");

const Names = Schema.optional(Schema.Record(Schema.String, Schema.String));
const Manifest = Schema.fromJsonString(
  Schema.Struct({ name: Schema.String, version: Schema.String, dependencies: Names }),
);

async function manifestAt(folder: string) {
  return Schema.decodeUnknownSync(Manifest)(await Bun.file(join(folder, "package.json")).text());
}

async function folderOf(name: string, from: string): Promise<string> {
  const nested = join(from, "node_modules", name);
  if (await Bun.file(join(nested, "package.json")).exists()) return nested;
  return join(ROOT, "node_modules", name);
}

async function noticeIn(folder: string) {
  const file = (await readdir(folder)).find((name) => /^(?:licen[cs]e|copying)/iu.test(name));
  return file ? Bun.file(join(folder, file)).text() : undefined;
}

/** All packages that these ones need, with each package once. */
async function closureOf(names: readonly string[]) {
  const found = new Map<string, string>();
  const queue = names.map((name) => ({ name, from: ROOT }));
  for (const { name, from } of queue) {
    const folder = await folderOf(name, from);
    if (found.has(folder)) continue;
    const { version, dependencies = {} } = await manifestAt(folder);
    found.set(folder, `${name} ${version}`);
    queue.push(...Object.keys(dependencies).map((needed) => ({ name: needed, from: folder })));
  }
  return found;
}

async function fontNotices() {
  const files = (await readdir(FONTS)).filter((name) => name.endsWith(".txt")).toSorted();
  return Promise.all(files.map((name) => Bun.file(join(FONTS, name)).text()));
}

/** The licences of the fonts and of the packages that can be in the build. */
export async function packageNotices() {
  const project = await manifestAt(ROOT);
  const packages = await closureOf(Object.keys(project.dependencies ?? {}));
  for (const name of BUILT_IN) {
    const folder = await folderOf(name, ROOT);
    packages.set(folder, `${name} ${(await manifestAt(folder)).version}`);
  }
  const notices = await Promise.all(
    [...packages].map(async ([folder, title]) => ({ title, text: await noticeIn(folder) })),
  );
  const missing = notices.filter(({ title, text }) => !text && !title.startsWith(OWN));
  if (missing.length > 0) {
    throw new Error(`No licence text: ${missing.map(({ title }) => title).join(", ")}`);
  }
  const texts = notices
    .toSorted((one, two) => (one.title < two.title ? -1 : 1))
    .flatMap(({ title, text }) => (text ? [`${title}\n\n${text}`] : []));
  return [...(await fontNotices()), ...texts]
    .map((text) => `${text.replaceAll("\r\n", "\n").trim()}\n`)
    .join(RULE);
}

if (import.meta.main) await Bun.write(PACKAGE_NOTICES, await packageNotices());
