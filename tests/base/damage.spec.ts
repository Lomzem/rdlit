import { chmodSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { choose, test } from "./fixture.ts";
import { Git, randomFrom } from "./git.ts";
import { loggedBy } from "./random-repository.ts";

const SHARDS = [1, 2, 3, 4];
const ROUNDS = Number(process.env.ROUNDS ?? 30);
const FILE = "rtl/regs.rdl";
/** A damaged repository gives one of these, and never "failed" or another text. */
const REASONS = ["damaged", "missing-object", "unsupported-format"];

function textOf(revision: number) {
  return Array.from({ length: 60 }, (_, index) =>
    index === revision ? `reg changed${revision};\n` : `reg r${index} @ ${index * 4};\n`,
  ).join("");
}

function objectFilesOf({ directory }: Git) {
  const objects = join(directory, ".git/objects");
  return readdirSync(objects, { recursive: true, encoding: "utf8" })
    .map((name) => join(objects, name))
    .filter((path) => statSync(path).isFile() && !path.endsWith(".rev"));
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

for (const shard of SHARDS) {
  test(`never gives a wrong text from a damaged repository, part ${shard}`, async ({
    page,
    disk,
  }) => {
    test.setTimeout(60_000);
    const random = randomFrom(shard * 77 + Number(process.env.SEED ?? 0));
    const git = Git.init(join(disk, "repository"));
    for (let revision = 0; revision < 12; revision += 1) {
      git.commit({ [FILE]: textOf(revision) });
      // Two packs with deltas in half of the parts, and one pack with loose objects in the others.
      if (revision === 5 || (shard % 2 === 0 && revision === 9)) git.run("repack", "-dq");
    }
    const expected = {
      texts: [textOf(11), textOf(1)],
      history: loggedBy(git, "HEAD", FILE).map(({ id }) => id),
    };
    expect(await choose(page, disk, `repository/${FILE}`)).toBeUndefined();
    const read = () =>
      page.evaluate(async (path) => {
        const repository = await rdlit.known(await rdlit.fileAt(folder, path));
        if (typeof repository !== "object") throw new Error("not remembered");
        const [newest, oldest, history] = await Promise.all([
          repository.read(),
          repository.read({ ref: "refs/heads/old" }),
          repository.history(),
        ]);
        await repository.close();
        return { reads: [newest, oldest], history };
      }, `repository/${FILE}`);
    git.run("branch", "old", "HEAD~10");

    let refused = 0;
    for (let round = 0; round < ROUNDS; round += 1) {
      const files = objectFilesOf(git);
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

      const { reads, history } = await read();
      const told = `${damage} in ${path.slice(git.directory.length)}, round ${round}`;
      for (const [index, given] of reads.entries()) {
        if ("value" in given) expect(given.value.text, told).toBe(expected.texts[index]);
        else expect(REASONS, `${told}: ${given.reason}`).toContain(given.reason);
        if ("reason" in given) refused += 1;
      }
      if ("reason" in history) expect(REASONS, told).toContain(history.reason);
      else
        expect(
          history.value.map(({ id }) => id),
          told,
        ).toEqual(expected.history);
      writeFileSync(path, original);
    }
    expect(refused).toBeGreaterThan(ROUNDS / 4);
    const { reads } = await read();
    expect(reads.map((given) => "value" in given && given.value.text)).toEqual(expected.texts);
  });
}
