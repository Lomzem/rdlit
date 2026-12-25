import { chmodSync, mkdirSync, readdirSync, truncateSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { choose, test } from "./fixture.ts";
import { Git } from "./git.ts";

const FILE = "rtl/regs.rdl";
const OLD = "addrmap old {};\n";
const NEW = "addrmap new {};\n";

function twoCommits(directory: string, ...options: string[]) {
  const git = Git.init(directory, ...options);
  git.commit({ [FILE]: OLD, "other.rdl": "other\n" }, "add");
  git.commit({ [FILE]: NEW }, "change");
  return git;
}

/** What the module gives for the file in a repository of this shape. */
const SHAPES: Readonly<
  Record<
    string,
    { make: (directory: string) => string | void; gives: { text: string } | { reason: string } }
  >
> = {
  loose: { make: (at) => void twoCommits(at), gives: { text: NEW } },
  packed: { make: (at) => void twoCommits(at).run("gc", "-q"), gives: { text: NEW } },
  "decomposed name of macOS for a composed one in git": {
    make: (at) => {
      const git = Git.init(at);
      git.commit({ "r\u00E9gs.rdl": NEW });
      git.run("config", "core.precomposeUnicode", "true");
      git.write("re\u0301gs.rdl", NEW);
      return "re\u0301gs.rdl";
    },
    gives: { text: NEW },
  },
  worktree: {
    make: (at) => void twoCommits(`${at}-source`).run("worktree", "add", "-q", "-b", "w", at),
    gives: { reason: "linked" },
  },
  "no repository": {
    make: (at) => new Git(at).write(FILE, NEW),
    gives: { reason: "no-repository" },
  },
  "empty .git directory": {
    make: (at) => {
      new Git(at).write(FILE, NEW);
      mkdirSync(join(at, ".git"));
    },
    gives: { reason: "no-repository" },
  },
  "pack of more than 1 GiB": {
    make: (at) => {
      twoCommits(at).run("gc", "-q");
      const packs = join(at, ".git/objects/pack");
      const pack = readdirSync(packs).find((name) => name.endsWith(".pack")) ?? "";
      chmodSync(join(packs, pack), 0o600);
      truncateSync(join(packs, pack), 2 ** 30 + 1);
    },
    gives: { reason: "too-large" },
  },
};

for (const [shape, { make, gives }] of Object.entries(SHAPES)) {
  test(`gives the text or the reason: ${shape}`, async ({ page, disk }) => {
    const file = make(join(disk, "repository")) ?? FILE;
    const reason = await choose(page, join(disk, "repository"), `repository/${file}`);
    const read = reason === undefined ? await page.evaluate(() => repository.read()) : { reason };
    expect("value" in read ? { text: read.value.text } : read).toEqual(gives);
  });
}
