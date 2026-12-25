import { basename, join } from "node:path";
import { expect } from "@playwright/test";
import { choose, test } from "./fixture.ts";
import { Git } from "./git.ts";
import { answersOf, createRandomRepository, RANDOM_FILE } from "./random-repository.ts";

const SHARDS = [1, 2];
const REPOSITORIES = Number(process.env.REPOSITORIES ?? 2);

for (const shard of SHARDS) {
  test(`shows what git shows, part ${shard}`, async ({ page, disk }) => {
    test.setTimeout(60_000);
    Git.init(join(disk, "first")).commit({ "a.rdl": "a" });
    expect(await choose(page, disk, "first/a.rdl")).toBeUndefined();
    for (let index = 0; index < REPOSITORIES; index += 1) {
      // So the first runs of the parts have different shapes.
      const seed = shard * 1002 + index + Number(process.env.SEED ?? 0);
      const { git, shape } = createRandomRepository(join(disk, `random-${index}`), seed);
      const { versions, texts, named, histories, names } = answersOf(git, shape);
      const given = await page.evaluate(
        async ({ path, wanted, from }) => {
          const repository = await rdlit.known(await rdlit.fileAt(folder, path));
          if (typeof repository !== "object") throw new Error("not remembered");
          const answers = {
            names: await repository.versions(),
            texts: await Promise.all(wanted.map((version) => repository.read(version))),
            histories: await Promise.all(from.map((version) => repository.history(version))),
          };
          await repository.close();
          return answers;
        },
        { path: `${basename(git.directory)}/${RANDOM_FILE}`, wanted: versions, from: named },
      );
      const shown = given.texts.map((text) => ("value" in text ? { text: text.value.text } : text));
      expect(shown, `seed ${seed}, ${shape}`).toEqual(texts);
      expect(given.histories).toEqual(histories.map((value) => ({ value })));
      expect(given.names).toEqual({ value: names });
    }
  });
}
