import { readdir } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { prepareTlc, runTlc, SPEC } from "./tlc.ts";

const PASSED = 0;
const BROKEN = [12, 13];
const cores = process.env.CI ? availableParallelism() : Math.ceil(availableParallelism() / 2);
const atOnce = Math.max(2, Math.floor(cores / 2));

interface Check {
  readonly name: string;
  readonly run: () => Promise<{ ok: boolean; log: string }>;
}

function checksOf(file: string, config: string): Check[] {
  const name = file.replace(".cfg", "");
  // "DiskOwner" checks the module "Disk".
  const [module = name] = /^[A-Z][a-z]+/u.exec(name) ?? [];
  const rules = [...config.matchAll(/^(?:INVARIANT|PROPERTY) (\w+)$/gmu)];
  const model: Check = {
    name,
    // The mutants end long before the model, which then has all cores.
    run: () =>
      runTlc({ module, config, workers: cores }, ({ exitCode, log }) => ({
        ok: exitCode === PASSED,
        log,
      })),
  };
  const mutants = rules.map(([line, rule = ""]): Check => ({
    name: `${name} catches the mutant ${rule}`,
    run: () => {
      const onlyRule = config
        .replaceAll(/^(?:INVARIANT|PROPERTY) \w+\n/gmu, "")
        .replace('Mutant = ""', `Mutant = "${rule}"`)
        .concat(`${line}\n`);
      return runTlc({ module, config: onlyRule, workers: 1 }, ({ exitCode, log }) => ({
        ok: BROKEN.includes(exitCode),
        log,
      }));
    },
  }));
  return [model, ...mutants];
}

await prepareTlc();
const all = (await readdir(SPEC)).filter(
  (file) => file.endsWith(".cfg") && !file.includes("Replay"),
);
const asked = process.argv.slice(2).map((name) => `${name}.cfg`);
const files = asked.length > 0 ? asked : all;
const checks = await Promise.all(
  files.map(async (file) => checksOf(file, await Bun.file(join(SPEC, file)).text())),
);
const queue = checks.flat();

async function work() {
  for (let check = queue.shift(); check; check = queue.shift()) {
    const started = performance.now();
    const { ok, log } = await check.run();
    const states = /^\d+ states generated, (\d+) distinct states found, 0 states left/mu.exec(
      log,
    )?.[1];
    const seconds = ((performance.now() - started) / 1000).toFixed(1);
    console.log(
      `${ok ? "ok  " : "FAIL"} ${check.name}${states ? `, ${states} states` : ""}, ${seconds} s`,
    );
    if (ok) continue;
    console.log(log.slice(-6000));
    process.exitCode = 1;
  }
}
await Promise.all(Array.from({ length: atOnce }, work));
