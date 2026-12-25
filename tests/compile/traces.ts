import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { prepareTlc, runTlc, SPEC } from "../../scripts/tlc.ts";

const PUNCTUATION: Readonly<Record<string, string>> = {
  "<<": "[",
  ">>": "]",
  "[": "{",
  "]": "}",
  "{": "[",
  "}": "]",
  "(": "{",
  ")": "}",
  "@@": ",",
  TRUE: "true",
  FALSE: "false",
};
const TOKEN = /"[^"]*"|(\w+)\s*(?:\|->|:>)|<<|>>|@@|[[\](){},]|-?\w+/gu;

function jsonOf(value: string) {
  return value.replaceAll(TOKEN, (token: string, key?: string) => {
    if (key !== undefined) return `"${key}":`;
    if (token in PUNCTUATION) return PUNCTUATION[token] ?? token;
    return /^[a-z]/u.test(token) ? `"${token}"` : token;
  });
}

function stateOf(block: string): unknown {
  const parts = block.split(/^\/\\ (\w+) = /mu).slice(1);
  const fields = parts.flatMap((name, index) =>
    index % 2 === 0 ? [`"${name}":${jsonOf(parts[index + 1] ?? "")}`] : [],
  );
  return JSON.parse(`{${fields.join(",")}}`);
}

/** Random behaviours of a model. The same seed gives the same behaviours. */
export async function tracesOf(
  module: string,
  options: { seed: number; count: number; depth: number; config?: string },
) {
  await prepareTlc();
  const args = ["-simulate", `num=${options.count},file=SCRATCH/trace`];
  args.push("-depth", String(options.depth), "-seed", String(options.seed));
  const config = await readFile(join(SPEC, `${options.config ?? module}Replay.cfg`), "utf8");
  return runTlc({ module, config, workers: 1, args }, async ({ log, exitCode }, scratch) => {
    if (exitCode !== 0) throw new Error(log);
    const files = (await readdir(scratch)).filter((file) => file.startsWith("trace"));
    const texts = await Promise.all(files.map((file) => readFile(join(scratch, file), "utf8")));
    return texts.map((text) =>
      text
        .split(/^STATE_\d+ ==\s*$/mu)
        .slice(1)
        .map((block) => stateOf(block.replace(/^=+$/mu, ""))),
    );
  });
}
