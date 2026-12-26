import { heapStats } from "bun:jsc";
import { afterAll, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { cpSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { deflateSync } from "node:zlib";
import { Effect } from "effect";
import { Git, harm, randomFrom, roundsOf, scratch, thorough } from "../../../../tests/base/git.ts";
import {
  createRepositoryToDamage,
  DAMAGE_REASONS,
  DAMAGED_FILE,
  damageOneOf,
} from "../../../../tests/base/damaged.ts";
import {
  answerTo,
  Disk,
  handlesOn,
  snapshotOf,
  wholeHistory,
} from "../../../../tests/base/moments.ts";
import type { Version } from "../protocol.ts";
import { fromFile } from "../text.ts";
import { Repository } from "./repository.ts";

// Each test starts git many times, which is slow on a busy machine.
setDefaultTimeout(60_000);

const FILE = "regs.rdl";
const HEAD = { ref: "HEAD" };
const ROUNDS = roundsOf(60, 500);
const seed = Number(process.env.SEED ?? 1);
const LIMIT = 128 * 2 ** 20;
/** https://git-scm.com/docs/pack-format#_version_2_pack_idx_files_support_packs_larger_than_4_gib_and */
const NAMES = 8 + 256 * 4;
const [NAME, CRC, OFFSET, CHECKSUM] = [20, 4, 4, 20];

const directory = scratch("damage");
const original = Git.init(join(directory, "original"));
original.commit({ [FILE]: "one" });
original.commit({ [FILE]: "two" });
let count = 0;
let git: Git;
beforeEach(() => {
  git = new Git(join(directory, String((count += 1))));
  git.time = original.time;
  cpSync(original.directory, git.directory, { recursive: true });
});
afterAll(() => rmSync(directory, { recursive: true }));

function openOn(disk: Disk) {
  return new Repository(...handlesOn(disk, FILE));
}

function openNow() {
  return openOn(new Disk([snapshotOf(git.directory)]));
}

function readFrom(disk: Disk, version: Version = HEAD) {
  return answerTo(Effect.map(openOn(disk).read(version), ({ text }) => text));
}

function readNow(version: Version = HEAD) {
  return readFrom(new Disk([snapshotOf(git.directory)]), version);
}

function memoryInUse() {
  Bun.gc(true);
  return heapStats().extraMemorySize;
}

function pathOf(id: string) {
  return `.git/objects/${id.slice(0, 2)}/${id.slice(2)}`;
}

/** What git shows, or undefined if it refuses. */
function shownByGit(version: string) {
  const { status, stdout } = git.try(["show", `${version}:${FILE}`]);
  return status === 0 ? stdout.toString() : undefined;
}

async function readWith(damage: (index: Buffer) => Buffer, version?: Version) {
  git.run("repack", "-adq");
  const files = [...snapshotOf(git.directory)].map(
    ([path, content]) =>
      [
        path,
        content && path.endsWith(".idx") ? new Uint8Array(damage(Buffer.from(content))) : content,
      ] as const,
  );
  return readFrom(new Disk([new Map(files)]), version);
}

function entryOf(index: Buffer, revision: string) {
  const name = Buffer.from(git.run("rev-parse", revision), "hex");
  const entries = index.readUInt32BE(NAMES - 4);
  const entry = (index.indexOf(name, NAMES) - NAMES) / NAME;
  return { name: NAMES + entry * NAME, offset: NAMES + entries * (NAME + CRC) + entry * OFFSET };
}

function withChecksum(index: Buffer) {
  const content = index.subarray(0, -CHECKSUM);
  return Buffer.concat([content, createHash("sha1").update(content).digest()]);
}

/** Changes one bit of the hash of the first commit. */
function hide(index: Buffer) {
  const { name } = entryOf(index, "HEAD~1");
  index.writeUInt8(index.readUInt8(name + NAME - 1) ^ 1, name + NAME - 1);
  return index;
}

test("refuses another object in the place of the right one", async () => {
  expect(await readWith((index) => index)).toBe("two");
  const swapped = await readWith((index) => {
    const [one, two] = [`HEAD~1:${FILE}`, `HEAD:${FILE}`].map((name) => entryOf(index, name));
    const offset = index.readUInt32BE(one?.offset);
    index.copy(index, one?.offset, two?.offset, (two?.offset ?? 0) + OFFSET);
    index.writeUInt32BE(offset, two?.offset);
    return withChecksum(index);
  });
  expect(swapped).toBe("damaged");
});

test("does not call an object missing when only its index is damaged", async () => {
  const commit = git.run("rev-parse", "HEAD~1");
  expect(await readWith((index) => index, { commit })).toBe("one");
  expect(await readWith(hide, { commit })).toBe("damaged");
  expect(await readWith(hide, { commit: commit.slice(0, 8) })).toBe("damaged");
});

/** A part of a zlib stream that keeps its content as it is. */
function storedBlock(content: Buffer, last: number) {
  const size = Buffer.alloc(5);
  size.writeUInt8(last);
  size.writeUInt16LE(content.length, 1);
  size.writeUInt16LE(0xffff - content.length, 3);
  return Buffer.concat([size, content]);
}

test("reads a loose object whose header is in two parts of the file", async () => {
  const id = git.run("rev-parse", `HEAD:${FILE}`);
  const whole = Buffer.from("blob 3\0two");
  // The first 4096 bytes end after "blob".
  const empty = Array.from({ length: 817 }, () => storedBlock(Buffer.of(), 0));
  const checksum = deflateSync(whole).subarray(-4);
  const parts = [storedBlock(whole.subarray(0, 4), 0), storedBlock(whole.subarray(4), 1), checksum];
  const content = Buffer.concat([Buffer.of(0x78, 0x01), ...empty, ...parts]);
  rmSync(join(git.directory, pathOf(id)));
  git.write(pathOf(id), content);
  expect(git.run("cat-file", "blob", id)).toBe("two");
  expect(await readNow()).toBe("two");
});

test("refuses the versions when HEAD names a branch that is not UTF-8", async () => {
  git.write(".git/HEAD", Buffer.from("ref: refs/heads/\u00FF\n", "latin1"));
  expect(await answerTo(Effect.map(openNow().versions, String))).toBe("unsupported-format");
});

test("leaves out a branch whose name is not UTF-8", async () => {
  const snapshot = snapshotOf(git.directory);
  const content = snapshot.get(".git/refs/heads/main");
  const disk = new Disk([new Map([...snapshot, [".git/refs/heads/a\uFFFD", content]])]);
  const given = await answerTo(Effect.map(openOn(disk).versions, ({ branches }) => branches));
  expect(given).toEqual(await answerTo(Effect.map(openNow().versions, ({ branches }) => branches)));
});

test("tells a broken index from one in another format", async () => {
  for (const length of [0, 4, 7, 40, NAMES]) {
    expect(await readWith((index) => index.subarray(0, length)), `${length} bytes`).toBe("damaged");
  }
  const newer = await readWith((index) => {
    index.writeUInt32BE(3, 4);
    return withChecksum(index);
  });
  expect(newer).toBe("unsupported-format");
});

test("ends for each malformed tree, with the text that git shows", async () => {
  const random = randomFrom(seed);
  const names = ["a", "a file", FILE, "z", "é"];
  const blob = Buffer.from(git.run("rev-parse", `HEAD:${FILE}`), "hex");
  const entry = (name: string) =>
    Buffer.concat([Buffer.from(`${random.pick(["100644", "0100755"])} ${name}\0`), blob]);
  const healthy = Buffer.concat(names.map(entry));
  const snapshot = snapshotOf(git.directory);
  const seen = new Set<string>();
  for (let round = 0; round < ROUNDS; round += 1) {
    const content = harm(healthy, random);
    const tree = git.store("tree", content);
    const who = "a <a> 1 +0000";
    const commit = git.store("commit", `tree ${tree}\nauthor ${who}\ncommitter ${who}\n\nm`);
    const added = [tree, commit]
      .map(pathOf)
      .flatMap((path) => [
        [dirname(path), undefined] as const,
        [path, new Uint8Array(readFileSync(join(git.directory, path)))] as const,
      ]);
    const given = await readFrom(new Disk([new Map([...snapshot, ...added])]), { commit });
    seen.add(given);
    const told = `${content.toString("latin1")}\n${given}`;
    const refused = git.try(["ls-tree", tree]).status !== 0;
    expect(given === "damaged", told).toBe(refused);
    if (refused) continue;
    const { status, stdout } = git.try(["rev-parse", `${commit}:${FILE}`]);
    const found = status === 0 ? stdout.toString().trim() : undefined;
    // A changed mode makes a link or a submodule of the file.
    if (found === undefined) expect(given, told).toBe("not-in-version");
    else if (found === blob.toString("hex")) expect(["two", "not-a-file"], told).toContain(given);
    else expect(["missing-object", "not-a-file"], told).toContain(given);
  }
  for (const kind of ["two", "not-in-version", "damaged"]) expect([...seen]).toContain(kind);
});

test("lists each ref of packed-refs or refuses the file", async () => {
  const random = randomFrom(seed);
  const first = git.run("rev-parse", "HEAD~1");
  for (const name of ["main-2", "topic/a", "zé"]) git.run("branch", name, first);
  git.run("tag", "-am", "tag", "v1");
  git.run("tag", "-am", "tag", "v2", first);
  git.run("pack-refs", "--all", "--prune");
  const snapshot = snapshotOf(git.directory);
  const healthy = Buffer.from(snapshot.get(".git/packed-refs") ?? []);
  const lines = healthy.toString("latin1").split("\n");
  git.write(".git/packed-refs", `${healthy.toString()}${first} refs/heads/main\n`);
  expect(await answerTo(Effect.map(openNow().versions, String))).toBe("damaged");
  let accepted = 0;
  for (let round = 0; round < ROUNDS; round += 1) {
    const [one, two] = [random.below(lines.length), random.below(lines.length)];
    const moved = lines.with(one, lines[two] ?? "").join("\n");
    const content = round % 5 === 0 ? Buffer.from(moved, "latin1") : harm(healthy, random);
    git.write(".git/packed-refs", content);
    const shown = git.try(["for-each-ref", "--format=%(refname) %(objectname)"]);
    const repository = openOn(
      new Disk([new Map([...snapshot, [".git/packed-refs", new Uint8Array(content)]])]),
    );
    const given = await answerTo(repository.versions);
    if (typeof given === "string") {
      expect(given).toBe("damaged");
      expect(content.equals(healthy)).toBe(false);
      continue;
    }
    accepted += 1;
    const told = content.toString();
    expect(shown.status, `${told}\n${shown.stderr.toString()}`).toBe(0);
    const names = [...given.branches, ...given.remoteBranches, ...given.tags];
    const listed = new Map(
      shown.stdout
        .toString()
        .trimEnd()
        .split("\n")
        .map((line) => [
          line.slice(0, line.lastIndexOf(" ")),
          line.slice(line.lastIndexOf(" ") + 1),
        ]),
    );
    // The feature leaves out a name that is not UTF-8.
    const others = [...listed.keys()].filter((name) =>
      /^refs\/(?:heads|remotes|tags)\/[^\uFFFD]*$/u.test(name),
    );
    expect(names.toSorted(), told).toEqual(others.toSorted());
    for (const ref of names) {
      expect(String(await answerTo(repository.resolve({ ref }))), told).toBe(listed.get(ref) ?? "");
    }
  }
  expect(accepted).toBeGreaterThan(ROUNDS / 30);
});

test.each([1, 2] as const)("gives no wrong text from %d damaged packs", async (packs) => {
  const random = randomFrom(seed * 77 + packs);
  const {
    git: other,
    texts,
    history,
  } = createRepositoryToDamage(join(directory, `d${packs}`), packs);
  let refused = 0;
  for (let round = 0; round < ROUNDS; round += 1) {
    const { told, repair } = damageOneOf(other, random);
    const repository = new Repository(
      ...handlesOn(new Disk([snapshotOf(other.directory)]), DAMAGED_FILE),
    );
    const given = await Promise.all([
      answerTo(Effect.map(repository.read(HEAD), ({ text }) => text)),
      answerTo(Effect.map(repository.read({ ref: "refs/heads/old" }), ({ text }) => text)),
      answerTo(
        Effect.map(wholeHistory(repository), (commits) => commits.map(({ id }) => id).join()),
      ),
    ]);
    for (const [index, right] of [...texts, history.join()].entries()) {
      const one = given[index] ?? "";
      if (one === right) continue;
      expect(DAMAGE_REASONS, `${told}, round ${round}`).toContain(one);
      refused += 1;
    }
    repair();
  }
  expect(refused).toBeGreaterThan(ROUNDS / 2);
});

test("tells a commit that is not there from a lost object, and keeps the packs", async () => {
  git.run("repack", "-adq");
  const disk = new Disk([snapshotOf(git.directory)]);
  const repository = openOn(disk);
  const read = (commit: string) =>
    answerTo(Effect.map(repository.read({ commit }), ({ text }) => text));
  const [last, first] = [git.run("rev-parse", "HEAD"), git.run("rev-parse", "HEAD~1")];
  expect(await read(last)).toBe("two");
  for (const commit of ["1".repeat(40), "12345678"]) {
    expect(await read(commit)).toBe("unknown-version");
  }
  disk.locked.add([...(disk.states[0]?.keys() ?? [])].find((path) => path.endsWith(".pack")) ?? "");
  expect(await read(first)).toBe("one");
});

test("stops at the header of a loose object that is too large", async () => {
  const cut = deflateSync(Buffer.from(`blob ${LIMIT + 1}\0text`)).subarray(0, -8);
  const huge = deflateSync(Buffer.from(`blob ${"9".repeat(15)}\0text`));
  const longer = deflateSync(Buffer.from("blob 3\0text"));
  for (const [content, reason] of [
    [cut, "too-large"],
    [huge, "too-large"],
    [longer, "damaged"],
  ] as const) {
    const id = "ab".repeat(20);
    git.write(pathOf(id), content);
    const tree = Buffer.concat([Buffer.from(`100644 ${FILE}\0`), Buffer.from(id, "hex")]);
    const who = "T <t@example.com> 1 +0000";
    const commit = git.store(
      "commit",
      `tree ${git.store("tree", tree)}\nauthor ${who}\ncommitter ${who}\n\nlarge\n`,
    );
    expect(await readNow({ commit })).toBe(reason);
  }
});

const BOM = "\uFEFF";
const WHO = "T <t@example.com> 1 +0000";

/** Each gives the version to read, or nothing for `HEAD`. */
const REFUSED: Readonly<Record<string, () => { ref: string } | void>> = {
  ...Object.fromEntries(
    ["HEAD", "HEAD^{tree}", "v1"].map((named) => [
      `a file that is ${named}`,
      () => {
        git.run("tag", "-am", "tag", "v1");
        const id = Buffer.from(git.run("rev-parse", named), "hex");
        const tree = git.store("tree", Buffer.concat([Buffer.from(`100644 ${FILE}\0`), id]));
        const commit = `tree ${tree}\nauthor ${WHO}\ncommitter ${WHO}\n\nmessage\n`;
        git.write(".git/refs/heads/main", `${git.store("commit", commit)}\n`);
      },
    ]),
  ),
  "a replacement of the text by a commit": () => {
    const [blob, commit] = [`HEAD:${FILE}`, "HEAD~1"].map((name) => git.run("rev-parse", name));
    git.write(`.git/refs/replace/${blob}`, `${commit}\n`);
  },
  "a byte order mark in a loose ref": () => {
    git.run("pack-refs", "--all");
    git.write(".git/refs/heads/main", `${BOM}${git.run("rev-parse", "HEAD~1")}\n`);
  },
  "a byte order mark in packed-refs": () => {
    git.write(".git/packed-refs", `${BOM}${git.run("rev-parse", "HEAD")} refs/heads/main\n`);
    rmSync(join(git.directory, ".git/refs/heads/main"));
  },
  "a byte order mark in a commit": () => {
    const commit = `${BOM}${git.run("cat-file", "commit", "HEAD")}\n`;
    git.write(".git/refs/heads/main", `${git.store("commit", commit)}\n`);
  },
  "a byte order mark in a tag": () => {
    const id = git.run("rev-parse", "HEAD");
    const tag = `${BOM}object ${id}\ntype commit\ntag v1\ntagger ${WHO}\n\nmessage\n`;
    git.write(".git/refs/tags/v1", `${git.store("tag", tag)}\n`);
    return { ref: "refs/tags/v1" };
  },
};

test.each(Object.entries(REFUSED))("refuses, as git does, %s", async (_, make) => {
  const version = make() ?? HEAD;
  expect(git.try(["cat-file", "blob", `${version.ref}:${FILE}`]).status).not.toBe(0);
  expect(await readNow(version)).toBe("damaged");
});

test("cuts the history where a shallow file does", async () => {
  const id = git.run("rev-parse", "HEAD");
  const files = ["", `${id}\n`, id, `${id.toUpperCase()}\n`, `${id} more\n`];
  for (const text of [...files, `${BOM}${id}\n`, `${id}\n\n`, `${id}\nmore\n`]) {
    git.write(".git/shallow", text);
    const { status, stdout } = git.try(["log", "--format=%H", "--", FILE]);
    const given = await answerTo(wholeHistory(openNow()));
    const shown = typeof given === "string" ? given : given.map((commit) => commit.id).join("\n");
    expect(shown, text).toBe(status === 0 ? stdout.toString().trim() : "damaged");
  }
});

test("reads a long list of refs, but not such a file with settings or attributes", async () => {
  const id = git.run("rev-parse", "HEAD");
  const refs = Array.from({ length: 20_000 }, (_, index) => `${id} refs/tags/${index + 100_000}\n`);
  git.write(".git/packed-refs", refs.join(""));
  expect(await readNow({ ref: "refs/tags/119999" })).toBe("two");
  for (const path of [".gitattributes", ".git/info/attributes", ".git/config"]) {
    const before = snapshotOf(git.directory).get(path);
    git.write(path, `${"#".repeat(2 ** 20)}\n`);
    expect(await readNow(), path).toBe("too-large");
    git.write(path, before ?? "");
  }
  expect(await readNow()).toBe("two");
});

test("tells the caller when a replacement changed what it reads", async () => {
  const ask = async (names: readonly string[]) => {
    for (const name of names) git.run("replace", name, name.replace("HEAD", "HEAD~1"));
    const repository = openNow();
    const read = () => answerTo(Effect.map(repository.read(HEAD), (given) => given.replaced));
    // The second read finds the entries of the trees in memory.
    const given = [await read(), await read()];
    for (const name of names) git.run("replace", "-d", git.run("rev-parse", name));
    return given;
  };
  git.commit({ [FILE]: "three" });
  expect(await ask([])).toEqual([false, false]);
  expect(await ask(["HEAD~1"])).toEqual([false, false]);
  for (const name of ["HEAD", "HEAD^{tree}", `HEAD:${FILE}`]) {
    expect(await ask([name]), name).toEqual([true, true]);
  }
});

test("follows replacements as far as git does", async () => {
  const commits = Array.from({ length: 7 }, (_, index) => git.commit({ [FILE]: `text ${index}` }));
  const [start = "", second = "", third = ""] = commits;
  const replace = (name: string, id: string) => git.write(`.git/refs/replace/${name}`, `${id}\n`);
  const check = async (reason?: string) => {
    const shown = shownByGit(start);
    expect(shown === undefined).toBe(reason !== undefined);
    expect(await readNow({ commit: start })).toBe(shown ?? reason ?? "");
  };
  for (const [index, id] of commits.entries()) {
    await check(index > 4 ? "damaged" : undefined);
    if (index < 6) replace(id, commits[index + 1] ?? "");
  }
  // From the second commit back to the first one, so the chain never ends.
  replace(second, start);
  await check("damaged");
  rmSync(join(git.directory, ".git/refs/replace"), { recursive: true });
  // Git reads the hash at the end of a name, and leaves out a name without one.
  for (const name of ["main", "short/abc", start.slice(1), `${third}/x`]) {
    replace(name, second);
    await check();
  }
  for (const name of [`inner/${start}`, `${second}-old`]) {
    replace(name, name.startsWith("inner") ? second : third);
    await check();
  }
});

test("gives no text for a repository whose files are elsewhere", async () => {
  // This directory has the same path, so its file could pass for the one of the repository.
  git.write(`.git/${FILE}`, "");
  for (const place of ["../..", "..", "/elsewhere"]) {
    git.run("config", "core.worktree", place);
    expect(await readNow(), place).toBe("linked");
  }
  git.run("config", "--unset", "core.worktree");
  expect(await readNow()).toBe("two");
  git.run("config", "extensions.worktreeConfig", "true");
  git.write(".git/config.worktree", "[core]\n\tworktree = ../..\n");
  expect(await readNow()).toBe("linked");
});

test("does not ask for another try when the system refuses a file", async () => {
  const blob = pathOf(git.run("rev-parse", `HEAD:${FILE}`));
  const paths = [
    blob,
    blob.slice(0, blob.lastIndexOf("/")),
    ".git/config",
    ".git/refs/heads",
    ".git/objects",
    ".git",
  ];
  for (const locked of paths) {
    const disk = new Disk([snapshotOf(git.directory)]);
    disk.locked.add(locked);
    expect(await readFrom(disk), locked).toBe("unreadable");
    disk.locked.clear();
    expect(await readFrom(disk), locked).toBe("two");
  }
  // Another object there can have the same short hash.
  git.run("repack", "-aq");
  const commit = git.run("rev-parse", "HEAD");
  const disk = new Disk([snapshotOf(git.directory)]);
  disk.locked.add(dirname(pathOf(commit)));
  expect(await readFrom(disk)).toBe("two");
  expect(await readFrom(disk, { commit: commit.slice(0, 8) })).toBe("unreadable");
});

test.if(thorough)("refuses a text of more than 128 MiB before it decodes one", async () => {
  const zeros = new Uint8Array(LIMIT + 1);
  expect(await answerTo(fromFile(new File([zeros], FILE)))).toBe("too-large");
  const start = git.bytes(["cat-file", "-p", "HEAD"]);
  const commit = git.store("commit", Buffer.concat([start, zeros.subarray(start.length)]));
  git.run("tag", "large", commit);
  const blob = git.store("blob", zeros);
  git.run("update-index", "--cacheinfo", `100644,${blob},${FILE}`);
  git.run("commit", "-qm", "large");
  expect(await readNow(), "loose").toBe("too-large");
  expect(await readNow({ commit }), "loose").toBe("too-large");
  git.run("-c", "core.compression=1", "repack", "-adq");
  git.run("prune-packed");
  expect(await readNow(), "packed").toBe("too-large");
  expect(await readNow({ commit }), "packed").toBe("too-large");
});

test.if(thorough)("refuses pack indexes of more than 256 MiB together", async () => {
  const files = [...snapshotOf(git.directory)].filter(([path]) => !/objects\/../u.test(path));
  const content = new Uint8Array(2 ** 27 + 1);
  const packs = ["a.idx", "a.pack", "b.idx", "b.pack"].map(
    (name) => [`.git/objects/pack/pack-${name}`, content] as const,
  );
  const directories = [".git/objects", ".git/objects/pack"].map(
    (path) => [path, undefined] as const,
  );
  expect(await readFrom(new Disk([new Map([...files, ...directories, ...packs])]))).toBe(
    "too-large",
  );
});

test.if(thorough)("keeps at most some of the large objects in memory", async () => {
  const size = 4 * 2 ** 20;
  const { below } = randomFrom(seed);
  const content = new Uint8Array(size);
  const fill = (part: number) => {
    for (let at = 0; at < 2000; at += 1) content[part * 10_000 + at] = below(128);
  };
  for (let part = 0; part < 30; part += 1) fill(part);
  // Each revision has another part, so git stores a long chain of deltas.
  const commits = Array.from({ length: 30 }, (_, part) => {
    fill(part);
    return git.commit({ [FILE]: content });
  });
  git.run("repack", "-adq", "--depth=50");
  git.run("prune-packed");
  const repository = openOn(new Disk([snapshotOf(git.directory)]));
  const before = memoryInUse();
  for (const commit of commits) {
    expect(await answerTo(Effect.map(repository.read({ commit }), ({ bom }) => bom))).toBe(false);
  }
  expect(memoryInUse() - before).toBeLessThan(15 * size);
});
