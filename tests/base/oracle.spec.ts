import { basename, join } from "node:path";
import { expect } from "@playwright/test";
import { choose, test } from "./fixture.ts";
import { Git } from "./git.ts";
import { createRandomRepository, loggedBy, RANDOM_FILE, shownBy } from "./random-repository.ts";

const SHARDS = [1, 2, 3, 4];
const REPOSITORIES = Number(process.env.REPOSITORIES ?? 2);

for (const shard of SHARDS) {
  test(`shows what git shows, part ${shard}`, async ({ page, disk }) => {
    test.setTimeout(60_000);
    Git.init(join(disk, "first")).commit({ "a.rdl": "a" });
    expect(await choose(page, disk, "first/a.rdl")).toBeUndefined();
    for (let index = 0; index < REPOSITORIES; index += 1) {
      // So the first runs of the four parts have all shapes.
      const seed = shard * 1002 + index + Number(process.env.SEED ?? 0);
      const { git, shape } = createRandomRepository(join(disk, `random-${index}`), seed);
      const refs = git.run("for-each-ref", "--format=%(refname)").split("\n");
      const commits = git.run("rev-list", "--all").split("\n");
      const short = commits.map((id) => git.run("rev-parse", "--short=4", id));
      const versions = [
        ...["HEAD", ...refs].map((ref) => ({ ref })),
        ...[...commits, ...short].map((commit) => ({ commit })),
      ];
      const starts = versions.slice(0, refs.length + 1);
      const given = await page.evaluate(
        async ({ path, wanted, from }) => {
          const repository = await rdlit.known(await rdlit.fileAt(folder, path));
          if (typeof repository !== "object") throw new Error("not remembered");
          const names = await repository.versions();
          const texts = await Promise.all(wanted.map((version) => repository.read(version)));
          const histories = await Promise.all(from.map((version) => repository.history(version)));
          await repository.close();
          return { names, texts, histories };
        },
        { path: `${basename(git.directory)}/${RANDOM_FILE}`, wanted: versions, from: starts },
      );
      for (const [at, version] of versions.entries()) {
        const name = "ref" in version ? version.ref : version.commit;
        const text = given.texts[at];
        const told = `seed ${seed}, ${shape}, ${name}`;
        const shown = text && "value" in text ? { text: text.value.text } : text;
        expect(shown, told).toEqual(shownBy(git, name));
        const history = given.histories[at];
        if (history) expect(history, told).toEqual({ value: loggedBy(git, name) });
      }
      const below = (prefix: string) => refs.filter((ref) => ref.startsWith(prefix)).toSorted();
      expect(given.names).toEqual({
        value: {
          branch: shape === "detached" ? undefined : "refs/heads/main",
          branches: below("refs/heads/"),
          remoteBranches: below("refs/remotes/"),
          tags: below("refs/tags/"),
        },
      });
    }
  });
}
