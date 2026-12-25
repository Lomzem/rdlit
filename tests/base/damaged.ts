import { chmodSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Git, type randomFrom } from "./git.ts";
import { loggedBy } from "./random-repository.ts";

export const DAMAGED_FILE = "rtl/regs.rdl";
/** A damaged repository gives one of these, and never "failed" or another text. */
export const DAMAGE_REASONS = ["damaged", "missing-object", "unsupported-format", "too-large"];

function textOf(revision: number) {
  return Array.from({ length: 60 }, (_, index) =>
    index === revision ? `reg changed${revision};\n` : `reg r${index} @ ${index * 4};\n`,
  ).join("");
}

type Random = ReturnType<typeof randomFrom>;

const DAMAGES: readonly [string, (content: Buffer, random: Random) => Buffer | undefined][] = [
  [
    "one bit",
    (content, { below }) => {
      const at = below(content.length);
      content[at] = (content[at] ?? 0) ^ (1 << below(8));
      return content;
    },
  ],
  ["zeros", (content, { below }) => content.fill(0, below(content.length))],
  ["a short file", (content, { below }) => content.subarray(0, below(content.length))],
  ["no content", () => Buffer.alloc(0)],
  [
    "other bytes",
    (content, { below }) => {
      const at = below(content.length);
      return content.fill(below(256), at, Math.min(content.length, at + 1 + below(40)));
    },
  ],
  ["more bytes", (content) => Buffer.concat([content, content])],
  ["no file", () => undefined],
];

/** A repository with the branches `main` and `old`, and what a read of it must give. */
export function createRepositoryToDamage(directory: string, packs: 1 | 2) {
  const git = Git.init(directory);
  for (let revision = 0; revision < 12; revision += 1) {
    git.commit({ [DAMAGED_FILE]: textOf(revision) });
    if (revision === 5 || (packs === 2 && revision === 9)) git.run("repack", "-dq");
  }
  git.run("branch", "old", "HEAD~10");
  const history = loggedBy(git, "HEAD", DAMAGED_FILE).map(({ id }) => id);
  return { git, texts: [textOf(11), textOf(1)], history };
}

/** Damages one file with objects. */
export function damageOneOf({ directory }: Git, random: Random) {
  const objects = join(directory, ".git/objects");
  const files = readdirSync(objects, { recursive: true, encoding: "utf8" })
    .map((name) => join(objects, name))
    .filter((path) => statSync(path).isFile() && !path.endsWith(".rev"));
  // A loose object is one of many, so without this most damage would hit no object of a read.
  const packs = files.filter((path) => path.includes("/pack/"));
  const [first = "", ...others] = random.below(3) > 0 ? packs : files;
  const path = random.pick([first, ...others]);
  const [damage, apply] = random.pick([DAMAGES[0] ?? ["", () => undefined], ...DAMAGES]);
  const original = readFileSync(path);
  const damaged = apply(Buffer.from(original), random);
  chmodSync(path, 0o600);
  if (damaged === undefined) rmSync(path);
  else writeFileSync(path, damaged);
  return {
    told: `${damage} in ${path.slice(directory.length)}`,
    repair: () => writeFileSync(path, original),
  };
}
