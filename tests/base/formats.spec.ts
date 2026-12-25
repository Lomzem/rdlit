import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  readdirSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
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
  shallow: {
    make: (at) => {
      twoCommits(`${at}-source`);
      new Git(join(at, "..")).run("clone", "-q", "--depth=1", `file://${at}-source`, at);
    },
    gives: { text: NEW },
  },
  "file in a repository below the folder": {
    make: (at) => {
      twoCommits(at);
      const inner = Git.init(join(at, "inner"));
      inner.commit({ "a.rdl": "inner\n" });
      return "inner/a.rdl";
    },
    gives: { text: "inner\n" },
  },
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
  "extensions that change nothing": {
    make: (at) => {
      const git = twoCommits(at);
      git.run("config", "core.repositoryformatversion", "1");
      git.run("config", "extensions.preciousObjects", "true");
    },
    gives: { text: NEW },
  },
  "replaced commit": {
    make: (at) => {
      const git = twoCommits(at);
      git.run("replace", "HEAD", "HEAD~1");
    },
    gives: { text: OLD },
  },
  "ignored replacement": {
    make: (at) => {
      const git = twoCommits(at);
      git.run("replace", "HEAD", "HEAD~1");
      git.run("config", "core.useReplaceRefs", "false");
    },
    gives: { text: NEW },
  },
  worktree: {
    make: (at) => void twoCommits(`${at}-source`).run("worktree", "add", "-q", "-b", "w", at),
    gives: { reason: "linked" },
  },
  submodule: {
    make: (at) => {
      twoCommits(`${at}-source`);
      twoCommits(at).run("submodule", "--quiet", "add", `${at}-source`, "sub");
      return `sub/${FILE}`;
    },
    gives: { reason: "linked" },
  },
  "SHA-256": {
    make: (at) => void twoCommits(at, "--object-format=sha256"),
    gives: { reason: "sha256" },
  },
  reftable: {
    make: (at) => void twoCommits(at, "--ref-format=reftable"),
    gives: { reason: "reftable" },
  },
  "unknown extension": {
    make: (at) => {
      twoCommits(at);
      appendFileSync(
        join(at, ".git/config"),
        "[core]\nrepositoryformatversion = 1\n[extensions]\nfuture = true\n",
      );
    },
    gives: { reason: "unsupported-format" },
  },
  "pack index of version 1": {
    make: (at) => {
      const git = twoCommits(at);
      git.run("-c", "pack.indexVersion=1", "gc", "-q");
    },
    gives: { reason: "unsupported-format" },
  },
  "LFS pointer": {
    make: (at) => {
      Git.init(at).commit({
        [FILE]: `version https://git-lfs.github.com/spec/v1\noid sha256:${"a".repeat(64)}\nsize 9\n`,
      });
    },
    gives: { reason: "lfs-pointer" },
  },
  "partial clone without the text": {
    make: (at) => {
      twoCommits(`${at}-source`).run("config", "uploadpack.allowFilter", "true");
      const parent = new Git(join(at, ".."));
      parent.run("clone", "-q", "--filter=blob:none", "-n", `file://${at}-source`, at);
      new Git(at).write(FILE, NEW);
    },
    gives: { reason: "missing-object" },
  },
  "not in the commit": {
    make: (at) => {
      twoCommits(at).write("new.rdl", NEW);
      return "new.rdl";
    },
    gives: { reason: "not-in-version" },
  },
  "directory in the commit": {
    make: (at) => {
      const git = twoCommits(at);
      rmSync(join(at, "rtl"), { recursive: true });
      git.write("rtl", NEW);
      return "rtl";
    },
    gives: { reason: "not-a-file" },
  },
  "link in the commit": {
    make: (at) => {
      const git = twoCommits(at);
      const blob = git.bytes(["hash-object", "-w", "--stdin"], "other.rdl").toString().trim();
      git.run("update-index", "--add", "--cacheinfo", `120000,${blob},link.rdl`);
      git.run("commit", "-q", "-m", "link");
      git.write("link.rdl", NEW);
      return "link.rdl";
    },
    gives: { reason: "not-a-file" },
  },
  "text in Latin-1": {
    make: (at) => void Git.init(at).commit({ [FILE]: new Uint8Array([0x61, 0xe9, 0x0a]) }),
    gives: { reason: "not-utf8" },
  },
  "no commit": {
    make: (at) => Git.init(at).write(FILE, NEW),
    gives: { reason: "no-commits" },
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
  "empty loose ref over an older packed one": {
    make: (at) => {
      const git = Git.init(at);
      git.commit({ [FILE]: OLD });
      git.run("pack-refs", "--all");
      git.commit({ [FILE]: NEW });
      writeFileSync(join(at, ".git/refs/heads/main"), "");
    },
    gives: { reason: "damaged" },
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
