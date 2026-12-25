import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { Git, randomFrom, roundsOf, scratch, thorough } from "../../../../tests/base/git.ts";
import {
  answerTo,
  Disk,
  handlesOn,
  snapshotOf,
  stepsBetween,
  type Snapshot,
  wholeHistory,
} from "../../../../tests/base/moments.ts";
import type { NoBase } from "../errors.ts";
import { Repository } from "./repository.ts";

// Each test starts git many times, which is slow on a busy machine.
setDefaultTimeout(60_000);

const FILE = "regs.rdl";
const HEAD = { ref: "HEAD" };
/** File operations between two repacks. A slower one lets each look at the packs end. */
const SLOWEST_PACE = thorough ? 16 : 6;
const LOOSE = /objects\/[0-9a-f]{2}\//u;
const seed = Number(process.env.SEED ?? 1);
const rounds = roundsOf(100, 3000);

interface Head {
  readonly id: string;
  readonly text: string;
  readonly subjects: string;
}

/** The steps that `spec/Base.tla` allows, taken from the real git. */
const states: Snapshot[] = [];
/** What `HEAD` names in each state. */
const heads: Head[] = [];
/** The state before git deletes a commit. */
let undone = 0;
let git: Git;

beforeAll(() => {
  git = Git.init(scratch("moments"));
  let text = "";
  const commit = () => {
    text = `text ${text.length}`.padEnd(text.length + 7, "\n");
    git.commit({ [FILE]: text }, String(git.time));
  };
  // The commit before this one goes away.
  const undo = () => {
    git.run("reset", "-q", "--soft", "HEAD~1");
    commit();
    git.run("reflog", "expire", "--expire=now", "--all");
    git.run("prune", "--expire=now");
  };
  const repack = () => git.run("repack", "-adq");
  const prune = () => git.run("prune-packed", "-q");
  const packRefs = () => git.run("pack-refs", "--all", "--prune");
  commit();
  let before = snapshotOf(git.directory);
  let head = headNow(text);
  states.push(before);
  heads.push(head);
  const acts = [commit, packRefs, repack, prune, commit, repack, prune, repack, commit, repack];
  for (const act of [...acts, prune, packRefs, commit, undo]) {
    if (act === undo) undone = states.length - 1;
    act();
    const after = snapshotOf(git.directory);
    const steps = [...stepsBetween(before, after)];
    const next = headNow(text);
    const branch = ".git/refs/heads/main";
    for (const step of steps) {
      states.push(step);
      const moved = act === commit || act === undo ? step.get(branch) === after.get(branch) : true;
      heads.push(moved ? next : head);
    }
    before = after;
    head = next;
  }
});
afterAll(() => rmSync(git.directory, { recursive: true }));

function headNow(text: string) {
  return { id: git.run("rev-parse", "HEAD"), text, subjects: git.run("log", "--format=%s") };
}

function openOn(disk: Disk) {
  return new Repository(...handlesOn(disk, FILE));
}

function textFrom(repository: Repository) {
  return Effect.map(repository.read(HEAD), ({ text }) => text);
}

function questionsTo(repository: Repository): Effect.Effect<string, NoBase>[] {
  return [
    textFrom(repository),
    Effect.map(wholeHistory(repository), (commits) =>
      commits.map(({ message }) => message.trim()).join("\n"),
    ),
    repository.resolve(HEAD),
    Effect.map(repository.versions, ({ branches }) => branches.join()),
  ];
}

function answersIn(from: number, to: number) {
  const during = heads.slice(from, to + 1);
  return [
    during.map(({ text }) => text),
    during.map(({ subjects }) => subjects),
    during.map(({ id }) => id),
    ["refs/heads/main"],
  ];
}

/** Whether git deleted a commit that `HEAD` named. */
function isGone(from: number, to: number) {
  return heads[from]?.id !== heads[to]?.id && to > undone;
}

test("answers with a version of that moment, whenever git takes its steps", async () => {
  const { below } = randomFrom(seed);
  for (let round = 0; round < rounds; round += 1) {
    const disk = new Disk(states);
    disk.now = below(states.length);
    const repository = openOn(disk);
    if (below(4) === 0) await Promise.all(questionsTo(repository).map(answerTo));
    // Git takes some steps at once, because a read can last longer than they do.
    const burst = 1 + below(8);
    let operation = disk.operations + below(80);
    disk.changes = states.map((_, step) => {
      if (step % burst === 0) operation += 1 + below(20);
      return operation;
    });
    const from = disk.now;
    const given = await Promise.all(questionsTo(repository).map(answerTo));
    const versions = answersIn(from, disk.now);
    if (isGone(from, disk.now)) {
      versions[0]?.push("changed");
      versions[1]?.push("changed", "missing-object");
    }
    versions.forEach((right, index) => {
      expect(right, `round ${round}, states ${from} to ${disk.now}`).toContain(given[index] ?? "");
    });
  }
});

const DELETED = [
  ".git/refs/heads/main",
  ".git/objects/<id>/<id>",
  ".git/objects/<id>",
  ".git/objects/pack/pack-<id>.idx",
  ".git/objects/pack/pack-<id>.pack",
];

/** The states before a step. Without the thorough checks, one for each kind of thing that git deletes. */
function statesBefore() {
  const kinds = new Map<string, number>();
  for (const [now, next] of states.slice(1).entries()) {
    for (const path of states[now]?.keys() ?? []) {
      const kind = path.replaceAll(/[0-9a-f]{38,}|(?<=objects\/)[0-9a-f]{2}(?=\/|$)/gu, "<id>");
      if (!next.has(path) && !kinds.has(kind)) kinds.set(kind, now);
    }
  }
  for (const kind of DELETED) expect([...kinds.keys()]).toContain(kind);
  return thorough ? states.slice(1).keys() : new Set(kinds.values());
}

test("answers whenever git takes one step", async () => {
  for (const now of statesBefore()) {
    const state = states[now] ?? new Map();
    const versions = answersIn(now, now + 1);
    if (isGone(now, now + 1)) {
      versions[0]?.push("changed");
      versions[1]?.push("changed", "missing-object");
    }
    for (const [index, right] of versions.entries()) {
      const ask = (disk: Disk) => answerTo(questionsTo(openOn(disk))[index] ?? Effect.succeed(""));
      const whole = new Disk([state]);
      await ask(whole);
      for (let first = 1; first <= whole.operations; first += 1) {
        const disk = new Disk([state, states[now + 1] ?? state]);
        disk.changes = [first];
        expect(right, `state ${now}, operation ${first}`).toContain(await ask(disk));
      }
    }
  }
});

function textAndBranches(disk: Disk) {
  const repository = openOn(disk);
  const branches = Effect.map(repository.versions, (versions) => versions.branches.join());
  return Promise.all([textFrom(repository), branches].map(answerTo));
}

test("finds a branch while git packs it and deletes its directory", async () => {
  const other = Git.init(scratch("branch"));
  other.run("checkout", "-q", "-b", "feature/x");
  other.commit({ [FILE]: "text" });
  const before = snapshotOf(other.directory);
  other.run("pack-refs", "--all", "--prune");
  const after = snapshotOf(other.directory);
  rmSync(other.directory, { recursive: true });
  const steps = [before, ...stepsBetween(before, after)];
  expect(before.has(".git/refs/heads/feature")).toBe(true);
  expect(after.has(".git/refs/heads/feature")).toBe(false);
  const whole = new Disk([before]);
  await textAndBranches(whole);
  for (let first = 1; first <= whole.operations; first += 1) {
    for (let pace = 0; pace <= SLOWEST_PACE; pace += 1) {
      const disk = new Disk(steps);
      disk.changes = steps.slice(1).map((_, index) => first + index * pace);
      const given = await textAndBranches(disk);
      expect(given, `at ${first}, then ${pace}`).toEqual(["text", "refs/heads/feature/x"]);
    }
  }
});

test("tells a lost permission from a missing object, and works again after it", async () => {
  for (const now of [0, states.length - 1]) {
    for (const [index, versions] of answersIn(now, now).entries()) {
      const ask = (disk: Disk, repository = openOn(disk)) => {
        disk.now = now;
        const question = questionsTo(repository)[index] ?? Effect.succeed("");
        return answerTo(question);
      };
      const whole = new Disk(states);
      expect(versions).toEqual([await ask(whole)]);
      for (let closesAt = 1; closesAt <= whole.operations; closesAt += 1) {
        const disk = new Disk(states);
        disk.closesAt = closesAt;
        const repository = openOn(disk);
        expect(await ask(disk, repository), `operation ${closesAt}`).toBe("permission-denied");
        disk.closesAt = Infinity;
        expect(versions, `operation ${closesAt}`).toEqual([await ask(disk, repository)]);
      }
    }
  }
});

function isPacked(state: Snapshot) {
  return ![...state.keys()].some((path) => LOOSE.test(path));
}

function packedState() {
  return states.findLast(isPacked) ?? new Map<string, Uint8Array<ArrayBuffer>>();
}

/** The last state with all objects in one pack. Another repack can give another name to it. */
function repackedAs(
  name: string,
  change = (content: Uint8Array<ArrayBuffer>) => content,
  packed = packedState(),
) {
  return new Map(
    [...packed].map(([path, content]) => [
      path.replace(/pack-[0-9a-f]+/u, `pack-${name}`),
      // Git writes each file of a pack again.
      content && path.includes("/pack/") ? change(content.slice()) : content,
    ]),
  );
}

test.each([
  { names: "new", packs: ["a", "b", "c", "d", "e", "f"] },
  { names: "the same", packs: ["a", "a", "a", "a", "a", "a"] },
])("finds the text when git repacks again and again under $names names", async ({ packs }) => {
  const packed = packs.map((name) => repackedAs(name));
  const whole = new Disk(packed);
  const text = await answerTo(textFrom(openOn(whole)));
  expect(heads.map((head) => head.text)).toContain(text);
  for (let first = 1; first <= whole.operations; first += 1) {
    for (let pace = 0; pace <= SLOWEST_PACE; pace += 1) {
      const disk = new Disk(packed);
      disk.changes = packed.slice(1).map((_, index) => first + index * pace);
      const given = await answerTo(textFrom(openOn(disk)));
      expect(given, `at ${first}, then ${pace}`).toBe(text);
    }
  }
});

test("finds the text while git deletes the directory of a loose object with the same first digits", async () => {
  const id = heads[states.indexOf(packedState())]?.id ?? "";
  const empty = [`.git/objects/${id.slice(0, 2)}`, undefined] as const;
  const [old, ...packed] = ["a", "b", "c"].map((name) => new Map([...repackedAs(name), empty]));
  const disks = [old ?? new Map(), ...packed, repackedAs("c")];
  const whole = new Disk(disks);
  const text = await answerTo(textFrom(openOn(whole)));
  for (let first = 1; first <= whole.operations; first += 1) {
    for (let last = 0; last <= 8; last += 1) {
      const disk = new Disk(disks);
      disk.changes = [first, first + 5, first + 5 + last];
      const given = await answerTo(textFrom(openOn(disk)));
      expect(given, `at ${first}, then ${last}`).toBe(text);
    }
  }
});

test("finds the text when another pack takes the place of one with the same name", async () => {
  const copy = Git.init(scratch("repacked"));
  for (const [path, content] of packedState()) if (content) copy.write(path, content);
  copy.run("-c", "pack.compression=0", "repack", "-adqF");
  const packed = [packedState(), snapshotOf(copy.directory)];
  rmSync(copy.directory, { recursive: true });
  // Git writes the pack before its index, so for less than two looks they do not belong together.
  const [old = new Map(), ...later] = [...packed, ...packed].map((state) =>
    repackedAs("a", undefined, state),
  );
  const steps = [old, ...later].flatMap((next, index, all) => [
    ...stepsBetween(all[index - 1] ?? next, next),
  ]);
  const text = await answerTo(textFrom(openOn(new Disk([old]))));
  expect(steps.length).toBeGreaterThan(5);
  for (let first = 1; first <= 40; first += 1) {
    for (const pace of [2, 5, 9]) {
      const disk = new Disk([old, ...steps]);
      disk.changes = steps.map((_, index) => first + index * pace);
      const repository = openOn(disk);
      const given = await answerTo(textFrom(repository));
      expect([text, "changed"], `at ${first}, then ${pace}`).toContain(given);
      disk.changes = [];
      disk.now = steps.length;
      expect(await answerTo(textFrom(repository)), `after ${first} and ${pace}`).toBe(text);
    }
  }
});

test("does not take another order of the same packs for a repack", async () => {
  const packs = ["a", "b", "c"].flatMap((name) => [...repackedAs(name)]);
  const repository = openOn(new Disk([new Map(packs)]));
  const unknown = repository.read({ commit: "1".repeat(40) });
  expect(await answerTo(unknown)).toBe("unknown-version");
});

test("asks for another try when a repack never ends", async () => {
  const disk = new Disk(Array.from({ length: 400 }, (_, index) => repackedAs(`${index % 2}`)));
  disk.changes = disk.states.map((_, index) => index);
  expect(await answerTo(textFrom(openOn(disk)))).toBe("changed");
});

test("forgets a damaged pack when the user repairs it", async () => {
  const disk = new Disk([repackedAs("a", (content) => content.map(() => 0)), repackedAs("a")]);
  const repository = openOn(disk);
  expect(await answerTo(textFrom(repository))).toBe("damaged");
  disk.now = 1;
  expect(heads.map((head) => head.text)).toContain(await answerTo(textFrom(repository)));
});

test("reads a pack again that got another size at the same time", async () => {
  const cut = repackedAs("a", (content) => content.slice(0, -30));
  const disk = new Disk([cut, repackedAs("a")]);
  disk.isTimeless = true;
  const repository = openOn(disk);
  expect(await answerTo(textFrom(repository))).toBe("damaged");
  disk.now = 1;
  expect(heads.map((head) => head.text)).toContain(await answerTo(textFrom(repository)));
});

test("finds a folder again that the user deleted and made anew", async () => {
  const disk = new Disk(states);
  const repository = openOn(disk);
  const ask = async (now: number) => {
    disk.now = now;
    const given = await Promise.all(questionsTo(repository).map(answerTo));
    expect(given).toEqual(answersIn(now, now).map(([right = ""]) => right));
  };
  await ask(0);
  disk.folder += 1;
  await ask(0);
  await ask(states.length - 1);
});

/** One process of git makes all these commits, with an object in its own file as `git commit` does. */
function commitAll(on: Git, texts: readonly string[]) {
  const commits = texts.map((text) => {
    on.time += 60;
    const start = `commit refs/heads/main\ncommitter T <t@example.com> ${on.time} +0000\n`;
    return `${start}data 6\nchange\nM 100644 inline ${FILE}\ndata ${text.length}\n${text}\n`;
  });
  on.bytes(["-c", "fastimport.unpackLimit=1000", "fast-import", "--quiet"], commits.join(""));
  on.run("reset", "-q", "--hard");
  return on.run("rev-list", "--reverse", "HEAD").split("\n");
}

test("answers anew after git changes the history itself", async () => {
  const other = Git.init(scratch("history"));
  const ids = commitAll(
    other,
    Array.from({ length: 50 }, (_, index) => `${index}`),
  );
  const [, , , , fifth = "", sixth = ""] = ids;
  other.run("update-index", "--chmod=+x", FILE);
  ids.push(other.commit({}));
  const show = () => ({
    snapshot: snapshotOf(other.directory),
    text: other.run("show", `HEAD~10:${FILE}`),
    subjects: other.run("log", "--format=%H", "--", FILE),
  });
  const whole = show();
  other.write(".git/shallow", `${sixth}\n`);
  const shallow = show();
  rmSync(join(other.directory, ".git/shallow"));
  other.run("replace", other.run("rev-parse", "HEAD~10"), fifth);
  const replaced = show();
  rmSync(other.directory, { recursive: true });

  const shown = [whole, shallow, whole, replaced, whole];
  expect(new Set(shown.map(({ subjects }) => subjects.split("\n").length)).size).toBe(3);
  const disk = new Disk(shown.map(({ snapshot }) => snapshot));
  const repository = openOn(disk);
  const history = Effect.map(wholeHistory(repository), (commits) =>
    commits.map(({ id }) => id).join("\n"),
  );
  for (const [now, { text, subjects }] of shown.entries()) {
    const first = await Effect.runPromise(repository.history(HEAD, undefined));
    disk.now = now;
    const after = { key: first.key, skip: first.commits.length };
    if (now > 0) expect(await answerTo(repository.history(HEAD, after))).toBe("changed");
    const old = Effect.map(repository.read({ commit: ids.at(-11) ?? "" }), (read) => read.text);
    expect(await answerTo(old)).toBe(text);
    // The first request leaves a history with more parts, which the other two share.
    await answerTo(repository.history(HEAD, undefined));
    const both = await Promise.all([answerTo(history), answerTo(history)]);
    expect(both).toEqual([subjects, subjects]);
  }
});
