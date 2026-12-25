import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { $ } from "bun";
import { Schema } from "effect";
import { workerPackages } from "./worker-packages.ts";

const ENGINE = join(import.meta.dirname, "../src/features/format/engine");
const NOTICES = join(import.meta.dirname, "../static/third-party-notices.txt");
const CARGO_HOME = process.env.CARGO_HOME ?? join(homedir(), ".cargo");
const CARGO_TARGET_DIR = join(homedir(), ".cache/rdlit-engine");
const TARGET = "wasm32-unknown-unknown";
const MIT_OF_DLMALLOC =
  /📦 (?<title>dlmalloc-[\d.]+)<.*?<code>LICENSE-MIT<\/code><\/summary>\s*<pre>(?<license>.*?)<\/pre>/su;

const Metadata = Schema.Struct({
  packages: Schema.Array(
    Schema.Struct({ name: Schema.String, version: Schema.String, manifest_path: Schema.String }),
  ),
});

interface Notice {
  readonly title: string;
  readonly license: string;
}

$.cwd(ENGINE);
$.env({
  ...process.env,
  CARGO_TARGET_DIR,
  // Without this the artifact holds the paths of the machine that built it.
  RUSTFLAGS: `--remap-path-prefix=${CARGO_HOME}=cargo --remap-path-prefix=${ENGINE}=engine`,
});

function read(...path: string[]) {
  return Bun.file(join(...path)).text();
}

async function crates(): Promise<Notice[]> {
  const linked =
    await $`cargo tree --locked -e normal,no-proc-macro --target ${TARGET} --prefix none`.text();
  const metadata: unknown = await $`cargo metadata --locked --format-version 1`.quiet().json();
  const used = Schema.decodeUnknownSync(Metadata)(metadata).packages.filter(
    ({ name, version }) => name !== "engine" && linked.includes(`${name} v${version}`),
  );
  return Promise.all(
    used.map(async ({ name, version, manifest_path: manifest }) => {
      const directory = dirname(manifest);
      const own = await Bun.file(join(directory, "LICENSE-MIT")).exists();
      const license = await read(directory, own ? "LICENSE-MIT" : "LICENSE");
      return { title: `${name} ${version}`, license };
    }),
  );
}

async function standardLibrary(): Promise<Notice[]> {
  const docs = join((await $`rustc --print sysroot`.text()).trim(), "share/doc/rust");
  const library = await read(docs, "COPYRIGHT-library.html");
  const { title, license } = MIT_OF_DLMALLOC.exec(library)?.groups ?? {};
  if (title === undefined || license === undefined) throw new Error("No notice of dlmalloc");
  const mit = await read(docs, "licenses/MIT.txt");
  return [
    {
      title: (await $`rustc --version`.text()).replace("rustc", "Rust standard library"),
      license: mit.replace("<year> <copyright holders>", "The Rust Project Developers"),
    },
    {
      title: "Unicode data in the Rust standard library",
      license: await read(docs, "licenses/Unicode-3.0.txt"),
    },
    {
      title,
      license: license.replaceAll(/&#(\d+);/gu, (_, code) => String.fromCodePoint(Number(code))),
    },
  ];
}

await $`cargo build --locked --release --target ${TARGET}`;
await Bun.write(
  join(ENGINE, "engine.wasm"),
  Bun.file(join(CARGO_TARGET_DIR, TARGET, "release/engine.wasm")),
);
const notices = [...(await crates()), ...(await standardLibrary()), ...(await workerPackages())];
await Bun.write(
  NOTICES,
  notices
    .map(({ title, license }) => `${title.trim()}\n\n${license.trim()}\n`)
    .join(`\n${"-".repeat(80)}\n\n`)
    .replaceAll("\r\n", "\n"),
);
