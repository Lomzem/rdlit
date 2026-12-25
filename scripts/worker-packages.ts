import { join } from "node:path";
import { Glob } from "bun";
import { Schema } from "effect";
import { build } from "vite";

const ROOT = join(import.meta.dirname, "..");
const WORKER = join(ROOT, "src/features/base/worker.ts");
const PACKAGE = /^.*\/node_modules\/((?:@[^/]+\/)?[^/]+)\//u;
const COMMENT = /^(?:\/\/.*\n)+|^\/\*[^]*?\*\//u;
const APACHE_TERMS = /^[^]*?END OF TERMS AND CONDITIONS/u;
const Package = Schema.Struct({ version: Schema.String });

function read(...path: string[]) {
  return Bun.file(join(ROOT, "node_modules", ...path)).text();
}

async function headerOf(...path: string[]) {
  const [comment = ""] = COMMENT.exec(await read(...path)) ?? [];
  return comment.replaceAll(/^(?:\/\*|\/\/| \*\/?) ?/gmu, "");
}

/** The terms of the packages that do not have them all in one file for the license. */
const TERMS: Readonly<Record<string, () => Promise<readonly string[]>>> = {
  "clean-git-ref": async () => {
    const [terms = ""] = APACHE_TERMS.exec(await read("crc-32/LICENSE")) ?? [];
    return ["Copyright Eli White", terms];
  },
  diff3: () => Promise.all(["diff3.js", "onp.js"].map((file) => headerOf("diff3", file))),
  pako: () => Promise.all(["LICENSE", "lib/zlib/README"].map((file) => read("pako", file))),
};

/** The packages whose code is in the Worker for git, as Vite builds it. */
async function packagesOf(worker: string) {
  const built = await build({
    configFile: false,
    root: ROOT,
    logLevel: "error",
    build: { write: false, rolldownOptions: { input: worker } },
  });
  const outputs = [built].flat().flatMap((result) => ("output" in result ? result.output : []));
  const modules = outputs.flatMap((chunk) =>
    "modules" in chunk ? Object.keys(chunk.modules) : [],
  );
  const names = modules.flatMap((id) => PACKAGE.exec(id)?.[1] ?? []);
  return [...new Set(names)].toSorted();
}

async function licenseOf(name: string) {
  const own = await TERMS[name]?.();
  if (own) return own.map((text) => text.trim()).join("\n\n");
  const files = new Glob("{LICENSE,license}{,.md,-MIT}").scan(join(ROOT, "node_modules", name));
  for await (const file of files) return read(name, file);
  throw new Error(`No license of ${name}`);
}

/** The name and the license of each package in the Worker for git. */
export async function workerPackages() {
  const names = await packagesOf(WORKER);
  return Promise.all(
    names.map(async (name) => {
      const manifest: unknown = JSON.parse(await read(name, "package.json"));
      const { version } = Schema.decodeUnknownSync(Package)(manifest);
      return { title: `${name} ${version}`, license: await licenseOf(name) };
    }),
  );
}
