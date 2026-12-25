import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Git, scratch } from "../../../../tests/base/git.ts";
import { answerTo, Disk, handlesOn, snapshotOf } from "../../../../tests/base/moments.ts";
import { Repository } from "./repository.ts";

// Each test starts git many times, which is slow on a busy machine.
setDefaultTimeout(60_000);

const FILE = "rtl/regs.rdl";
const OLD = "addrmap old {};\n";
const NEW = "addrmap new {};\n";
const HEAD = { ref: "HEAD" };

const directory = scratch("formats");
afterAll(() => rmSync(directory, { recursive: true }));

function twoCommits(at: string, ...options: string[]) {
  const git = Git.init(at, ...options);
  git.commit({ [FILE]: OLD, "other.rdl": "other\n" }, "add");
  git.commit({ [FILE]: NEW }, "change");
  return git;
}

function configured(at: string, text: string) {
  const git = twoCommits(at);
  appendFileSync(join(at, ".git/config"), text);
  return git;
}

function openAt(at: string, file = FILE) {
  return new Repository(...handlesOn(new Disk([snapshotOf(at)]), file));
}

/** `make` gives the path of the file, if it is another one. */
interface Shape {
  readonly make: (directory: string) => string | void;
  readonly text?: string;
  readonly reason?: string;
}

/** What the module gives for `HEAD` in a repository of this shape. */
const SHAPES: Readonly<Record<string, Shape>> = {
  shallow: {
    make: (at) => {
      twoCommits(`${at}-source`);
      new Git(join(at, "..")).run("clone", "-q", "--depth=1", `file://${at}-source`, at);
    },
    text: NEW,
  },
  "file in a repository below the folder": {
    make: (at) => {
      twoCommits(at);
      const inner = Git.init(join(at, "inner"));
      inner.commit({ "a.rdl": "inner\n" });
      return "inner/a.rdl";
    },
    text: "inner\n",
  },
  "extensions that change nothing": {
    make: (at) => {
      const git = twoCommits(at);
      git.run("config", "core.repositoryformatversion", "1");
      git.run("config", "extensions.preciousObjects", "true");
    },
    text: NEW,
  },
  "replaced commit": {
    make: (at) => {
      const git = twoCommits(at);
      git.run("replace", "HEAD", "HEAD~1");
    },
    text: OLD,
  },
  "ignored replacement": {
    make: (at) => {
      const git = twoCommits(at);
      git.run("replace", "HEAD", "HEAD~1");
      git.run("config", "core.useReplaceRefs", "false");
    },
    text: NEW,
  },
  worktree: {
    make: (at) => void twoCommits(`${at}-source`).run("worktree", "add", "-q", "-b", "w", at),
    reason: "linked",
  },
  "no repository": {
    make: (at) => new Git(at).write(FILE, NEW),
    reason: "no-repository",
  },
  "empty .git directory": {
    make: (at) => {
      new Git(at).write(FILE, NEW);
      mkdirSync(join(at, ".git"));
    },
    reason: "no-repository",
  },
  submodule: {
    make: (at) => {
      twoCommits(`${at}-source`);
      twoCommits(at).run("submodule", "--quiet", "add", `${at}-source`, "sub");
      return `sub/${FILE}`;
    },
    reason: "linked",
  },
  "SHA-256": {
    make: (at) => void twoCommits(at, "--object-format=sha256"),
    reason: "sha256",
  },
  reftable: {
    make: (at) => void twoCommits(at, "--ref-format=reftable"),
    reason: "reftable",
  },
  "unknown extension": {
    make: (at) => {
      twoCommits(at);
      appendFileSync(
        join(at, ".git/config"),
        "[core]\nrepositoryformatversion = 1\n[extensions]\nfuture = true\n",
      );
    },
    reason: "unsupported-format",
  },
  "pack index of version 1": {
    make: (at) => {
      const git = twoCommits(at);
      git.run("-c", "pack.indexVersion=1", "gc", "-q");
    },
    reason: "unsupported-format",
  },
  "LFS pointer": {
    make: (at) => {
      Git.init(at).commit({
        [FILE]: `version https://git-lfs.github.com/spec/v1\noid sha256:${"a".repeat(64)}\nsize 9\n`,
      });
    },
    reason: "lfs-pointer",
  },
  "partial clone without the text": {
    make: (at) => {
      twoCommits(`${at}-source`).run("config", "uploadpack.allowFilter", "true");
      const parent = new Git(join(at, ".."));
      parent.run("clone", "-q", "--filter=blob:none", "-n", `file://${at}-source`, at);
      new Git(at).write(FILE, NEW);
    },
    reason: "missing-object",
  },
  "not in the commit": {
    make: (at) => {
      twoCommits(at).write("new.rdl", NEW);
      return "new.rdl";
    },
    reason: "not-in-version",
  },
  "directory in the commit": {
    make: (at) => {
      const git = twoCommits(at);
      rmSync(join(at, "rtl"), { recursive: true });
      git.write("rtl", NEW);
      return "rtl";
    },
    reason: "not-a-file",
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
    reason: "not-a-file",
  },
  "text in Latin-1": {
    make: (at) => void Git.init(at).commit({ [FILE]: new Uint8Array([0x61, 0xe9, 0x0a]) }),
    reason: "not-utf8",
  },
  "no commit": {
    make: (at) => Git.init(at).write(FILE, NEW),
    reason: "no-commits",
  },
  "empty loose ref over an older packed one": {
    make: (at) => {
      const git = Git.init(at);
      git.commit({ [FILE]: OLD });
      git.run("pack-refs", "--all");
      git.commit({ [FILE]: NEW });
      writeFileSync(join(at, ".git/refs/heads/main"), "");
    },
    reason: "damaged",
  },
  "alternates with only a comment": {
    make: (at) => twoCommits(at).write(".git/objects/info/alternates", "# nothing\n"),
    text: NEW,
  },
  "objects that another repository shares": {
    make: (at) => {
      twoCommits(`${at}-source`);
      new Git(directory).run("clone", "-q", "--shared", `${at}-source`, at);
    },
    reason: "linked",
  },
  "directory that another one shares": {
    make: (at) => twoCommits(at).write(".git/commondir", ".\n"),
    reason: "linked",
  },
  "commit without a file": {
    make: (at) => {
      const git = twoCommits(at);
      git.run("rm", "-rq", "--cached", ".");
      git.run("commit", "-qm", "empty");
      // Git knows the empty tree without a file for it.
      rmSync(join(at, ".git/objects/4b"), { recursive: true, force: true });
    },
    reason: "not-in-version",
  },
  "replacement that an included file turns off": {
    make: (at) => {
      const git = configured(at, "[include]\npath = more\n");
      git.write(".git/more", "[core]\nuseReplaceRefs = false\n");
      git.run("replace", "HEAD", "HEAD~1");
    },
    reason: "included-settings",
  },
  "replacement of another commit beside an included file": {
    make: (at) => {
      const git = configured(at, '[includeIf "gitdir:/x"]\npath = more\n');
      git.run("replace", "HEAD~1", "HEAD");
    },
    text: NEW,
  },
  "names that are not UTF-8": {
    make: (at) => {
      const git = twoCommits(at);
      git.run("pack-refs", "--all", "--prune");
      const id = git.run("rev-parse", "HEAD");
      const lines = [`${id} refs/heads/\u00FE`, `${id} refs/heads/\u00FF`, ""].join("\n");
      appendFileSync(join(at, ".git/packed-refs"), Buffer.from(lines, "latin1"));
    },
    text: NEW,
  },
  "HEAD with a name that is not UTF-8": {
    make: (at) =>
      twoCommits(at).write(".git/HEAD", Buffer.from("ref: refs/heads/\u00FF\n", "latin1")),
    reason: "unsupported-format",
  },
};

for (const [shape, { make, text = "", reason }] of Object.entries(SHAPES)) {
  test(`gives the text or the reason: ${shape}`, async () => {
    const at = join(directory, shape.replaceAll(/\W/gu, "-"));
    const file = make(at) ?? FILE;
    const given = await answerTo(openAt(at, file).read(HEAD));
    const shown: unknown = typeof given === "string" ? given : { text: given.text };
    expect(shown).toEqual(reason ?? { text });
  });
}

const EXTENSIONS =
  "objectformat=sha1 objectformat=sha256 objectformat=SHA1 objectformat=future refstorage=files refstorage=reftable refstorage=future partialclone=origin noop=1 noop-v1=1 relativeworktrees=true preciousobjects=true future=1 worktreeconfig=true compatobjectformat=sha256 submodulepathconfig=true";

test("reads no repository whose format git refuses", async () => {
  const at = join(directory, "extensions");
  const git = twoCommits(at);
  const refused: string[] = [];
  for (const version of [0, 1, 2]) {
    for (const extension of EXTENSIONS.split(" ")) {
      const core = `[core]\nrepositoryformatversion = ${version}\n`;
      git.write(".git/config", `${core}[extensions]\n${extension}\n`);
      const given = await answerTo(openAt(at).read(HEAD));
      const { status } = git.try(["cat-file", "-e", "HEAD"]);
      if (typeof given !== "string") expect(status, `${version} ${extension}`).toBe(0);
      // Git reads these two, but the feature does not know them.
      else if (status === 0) refused.push(`${version} ${extension}`);
      else expect(["unsupported-format", "sha256", "reftable"]).toContain(given);
    }
  }
  expect(refused).toEqual(["1 compatobjectformat=sha256", "1 submodulepathconfig=true"]);
});

test("refuses the history that grafts change, but not the text", async () => {
  const at = join(directory, "grafts");
  const git = twoCommits(at);
  const history = () => answerTo(openAt(at).history(HEAD, undefined));
  git.write(".git/info/grafts", "# nothing\n\n");
  expect(await history()).toMatchObject({ commits: [{ message: "change" }, { message: "add" }] });
  git.write(".git/info/grafts", `${git.run("rev-parse", "HEAD")}\n`);
  expect(git.run("log", "--format=%s", "--", FILE)).toBe("change");
  expect(await history()).toBe("grafts");
  expect(await answerTo(openAt(at).read(HEAD))).toMatchObject({ text: NEW });
});
