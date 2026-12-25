import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { roundsOf, scratch } from "../../../../tests/base/git.ts";
import {
  answerTo,
  Disk,
  handlesOn,
  snapshotOf,
  wholeHistory,
} from "../../../../tests/base/moments.ts";
import {
  answersOf,
  createRandomRepository,
  RANDOM_FILE,
} from "../../../../tests/base/random-repository.ts";
import { Repository } from "./repository.ts";

// Each test starts git many times, which is slow on a busy machine.
setDefaultTimeout(60_000);

const SEED = Number(process.env.SEED ?? 0);
const SEEDS = Array.from({ length: roundsOf(1, 15) }, (_, index) => SEED + index);

const directory = scratch("oracle");
afterAll(() => rmSync(directory, { recursive: true }));

test.each(SEEDS)("shows what git shows in the repository of seed %d", async (seed) => {
  const { git, shape } = createRandomRepository(join(directory, `random-${seed}`), seed);
  const wanted = answersOf(git, shape);
  const repository = new Repository(
    ...handlesOn(new Disk([snapshotOf(git.directory)]), RANDOM_FILE),
  );
  const texts = await Promise.all(
    wanted.versions.map((version) => answerTo(repository.read(version))),
  );
  const shown: unknown[] = texts.map((given) =>
    typeof given === "string" ? { reason: given } : { text: given.text },
  );
  expect(shown).toEqual([...wanted.texts]);
  for (const [index, version] of wanted.named.entries()) {
    const history: unknown = await answerTo(wholeHistory(repository, version));
    expect(history, version.ref).toEqual(wanted.histories[index]);
  }
  const names: unknown = await answerTo(repository.versions);
  expect(names).toEqual(wanted.names);
});
