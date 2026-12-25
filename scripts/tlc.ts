import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Releases after v1.7.4 replace their files, so their checksum changes.
const JAR_URL = "https://github.com/tlaplus/tlaplus/releases/download/v1.7.4/tla2tools.jar";
const SHA256 = "936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88";
const JAR = join(homedir(), ".cache/tla2tools/tla2tools-v1.7.4.jar");
const MAX_LOG = 64 * 1024 * 1024;

export const SPEC = join(import.meta.dirname, "../spec");

function isTlc(jar: string | Uint8Array) {
  return createHash("sha256").update(jar).digest("hex") === SHA256;
}

export async function prepareTlc() {
  if (isTlc(await readFile(JAR).catch(() => ""))) return;
  const response = await fetch(JAR_URL);
  const jar = new Uint8Array(await response.arrayBuffer());
  if (!isTlc(jar)) throw new Error(`${JAR_URL} does not match its checksum`);
  await mkdir(dirname(JAR), { recursive: true });
  // Another process can run the same file now, so the new one replaces it in one step.
  const download = `${JAR}.${randomUUID()}`;
  await writeFile(download, jar);
  await rename(download, JAR);
}

interface Run {
  readonly module: string;
  readonly config: string;
  readonly workers: number;
  readonly args?: readonly string[];
}

/** `inspect` runs before the scratch directory is deleted. */
export async function runTlc<A>(
  { module, config, workers, args = [] }: Run,
  inspect: (result: { log: string; exitCode: number }, scratch: string) => A | Promise<A>,
) {
  const scratch = await mkdtemp(join(tmpdir(), "rdlit-tlc-"));
  const configFile = join(scratch, "model.cfg");
  await writeFile(configFile, config);
  const options = [
    `-Djava.io.tmpdir=${scratch}`,
    "-XX:+UseParallelGC",
    `-XX:ParallelGCThreads=${workers}`,
    ...(workers === 1 ? ["-XX:TieredStopAtLevel=1"] : []),
    "-Xmx2g",
  ];
  const command = [
    ...options,
    "-cp",
    JAR,
    "tlc2.TLC",
    "-workers",
    String(workers),
    "-metadir",
    join(scratch, "states"),
    "-config",
    configFile,
    ...args.map((arg) => arg.replace("SCRATCH", scratch)),
    `${module}.tla`,
  ];
  const result = await new Promise<{ log: string; exitCode: number }>((resolve, reject) => {
    const run = execFile(
      process.env.JAVA ?? "java",
      command,
      { cwd: SPEC, maxBuffer: MAX_LOG },
      (error, log) => {
        if (run.exitCode === null || run.exitCode < 0) reject(error ?? new Error("TLC was killed"));
        else resolve({ log, exitCode: run.exitCode });
      },
    );
  });
  const inspected = await inspect(result, scratch);
  await rm(scratch, { recursive: true });
  return inspected;
}
