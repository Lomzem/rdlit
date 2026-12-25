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
  return value.replaceAll(TOKEN, (token: string, key?: string) =>
    key === undefined ? (PUNCTUATION[token] ?? token) : `"${key}":`,
  );
}

function stateOf(block: string, variables: readonly string[]): unknown {
  const parts = block.split(/^\/\\ (\w+) = /mu).slice(1);
  const fields = parts.flatMap((name, index) =>
    index % 2 === 0 && variables.includes(name)
      ? [`"${name}":${jsonOf(parts[index + 1] ?? "")}`]
      : [],
  );
  return JSON.parse(`{${fields.join(",")}}`);
}

/** Random behaviours of `spec/Base.tla`. The same seed gives the same ones. */
export async function tracesOf(options: {
  seed: number;
  count: number;
  depth: number;
  variables: readonly string[];
}) {
  await prepareTlc();
  const args = ["-simulate", `num=${options.count},file=SCRATCH/trace`];
  args.push("-depth", String(options.depth), "-seed", String(options.seed));
  const config = await readFile(join(SPEC, "BaseReplay.cfg"), "utf8");
  return runTlc(
    { module: "Base", config, workers: 1, args },
    async ({ log, exitCode }, scratch) => {
      if (exitCode !== 0) throw new Error(log);
      const files = (await readdir(scratch)).filter((file) => file.startsWith("trace"));
      const texts = await Promise.all(files.map((file) => readFile(join(scratch, file), "utf8")));
      return texts.map((text) =>
        text
          .split(/^STATE_\d+ ==\s*$/mu)
          .slice(1)
          .map((block) => stateOf(block.replace(/^=+$/mu, ""), options.variables)),
      );
    },
  );
}
