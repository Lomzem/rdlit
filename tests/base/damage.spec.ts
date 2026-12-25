import { join } from "node:path";
import { expect } from "@playwright/test";
import { createRepositoryToDamage, DAMAGE_REASONS, DAMAGED_FILE, damageOneOf } from "./damaged.ts";
import { choose, test } from "./fixture.ts";
import { randomFrom } from "./git.ts";

const ROUNDS = Number(process.env.ROUNDS ?? 5);

test("never gives a wrong text from a damaged repository", async ({ page, disk }) => {
  test.setTimeout(60_000);
  const random = randomFrom(77 + Number(process.env.SEED ?? 0));
  const { git, texts, history: ids } = createRepositoryToDamage(join(disk, "repository"), 2);
  expect(await choose(page, disk, `repository/${DAMAGED_FILE}`)).toBeUndefined();
  const read = () =>
    page.evaluate(async (path) => {
      const repository = await repositories.known(await repositories.fileAt(folder, path));
      if (typeof repository !== "object") throw new Error("not remembered");
      const [newest, oldest, history] = await Promise.all([
        repository.read(),
        repository.read({ ref: "refs/heads/old" }),
        repository.history(),
      ]);
      await repository.close();
      return { reads: [newest, oldest], history };
    }, `repository/${DAMAGED_FILE}`);

  for (let round = 0; round < ROUNDS; round += 1) {
    const { told, repair } = damageOneOf(git, random);
    const { reads, history } = await read();
    for (const [index, given] of reads.entries()) {
      if ("value" in given) expect(given.value.text, told).toBe(texts[index]);
      else expect(DAMAGE_REASONS, `${told}: ${given.reason}`).toContain(given.reason);
    }
    if ("reason" in history) expect(DAMAGE_REASONS, told).toContain(history.reason);
    else
      expect(
        history.value.map(({ id }) => id),
        told,
      ).toEqual(ids);
    repair();
  }
  const { reads } = await read();
  expect(reads.map((given) => "value" in given && given.value.text)).toEqual(texts);
});
