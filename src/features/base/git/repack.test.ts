import { expect, setDefaultTimeout, test } from "bun:test";
import { rmSync } from "node:fs";
import { Effect } from "effect";
import { Git, scratch } from "../../../../tests/base/git.ts";
import {
  answerTo,
  Disk,
  handlesOn,
  SLOWEST_PACE,
  snapshotOf,
  stepsBetween,
} from "../../../../tests/base/moments.ts";
import { Repository } from "./repository.ts";

// Each test reads the repository many times, which is slow on a busy machine.
setDefaultTimeout(60_000);

const FILE = "regs.rdl";
const TEXT = "text 4";

const git = Git.init(scratch("repack"));
const commits = Array.from({ length: 5 }, (_, index) => git.commit({ [FILE]: `text ${index}` }));
git.run("repack", "-adq");
git.run("prune-packed", "-q");
git.run("pack-refs", "--all", "--prune");
/** All objects are in one pack. */
const packed = snapshotOf(git.directory);
rmSync(git.directory, { recursive: true });

function openOn(disk: Disk) {
  return new Repository(...handlesOn(disk, FILE));
}

function textFrom(repository: Repository) {
  return Effect.map(repository.read({ ref: "HEAD" }), ({ text }) => text);
}

/** Another repack can give another name to the pack. */
function repackedAs(
  name: string,
  change = (content: Uint8Array<ArrayBuffer>) => content,
  state = packed,
) {
  return new Map(
    [...state].map(([path, content]) => [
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
  const disks = packs.map((name) => repackedAs(name));
  const whole = new Disk(disks);
  expect(await answerTo(textFrom(openOn(whole)))).toBe(TEXT);
  for (let first = 1; first <= whole.operations; first += 1) {
    for (let pace = 0; pace <= SLOWEST_PACE; pace += 1) {
      const disk = new Disk(disks);
      disk.changes = disks.slice(1).map((_, index) => first + index * pace);
      const given = await answerTo(textFrom(openOn(disk)));
      expect(given, `at ${first}, then ${pace}`).toBe(TEXT);
    }
  }
});

test("finds the text while git deletes the directory of a loose object with the same first digits", async () => {
  const id = commits.at(-1) ?? "";
  const empty = [`.git/objects/${id.slice(0, 2)}`, undefined] as const;
  const before = ["a", "b", "c"].map((name) => new Map([...repackedAs(name), empty]));
  const disks = [...before, repackedAs("c")];
  const whole = new Disk(disks);
  expect(await answerTo(textFrom(openOn(whole)))).toBe(TEXT);
  for (let first = 1; first <= whole.operations; first += 1) {
    for (let last = 0; last <= 8; last += 1) {
      const disk = new Disk(disks);
      disk.changes = [first, first + 5, first + 5 + last];
      const given = await answerTo(textFrom(openOn(disk)));
      expect(given, `at ${first}, then ${last}`).toBe(TEXT);
    }
  }
});

test("finds the text when another pack takes the place of one with the same name", async () => {
  const copy = Git.init(scratch("repacked"));
  for (const [path, content] of packed) if (content) copy.write(path, content);
  copy.run("-c", "pack.compression=0", "repack", "-adqF");
  const both = [packed, snapshotOf(copy.directory)];
  rmSync(copy.directory, { recursive: true });
  // Git writes the pack before its index, so for less than two looks they do not belong together.
  const [old = new Map(), ...later] = [...both, ...both].map((state) =>
    repackedAs("a", undefined, state),
  );
  const steps = [old, ...later].flatMap((next, index, all) => [
    ...stepsBetween(all[index - 1] ?? next, next),
  ]);
  expect(await answerTo(textFrom(openOn(new Disk([old]))))).toBe(TEXT);
  expect(steps.length).toBeGreaterThan(5);
  for (let first = 1; first <= 40; first += 1) {
    for (const pace of [2, 5, 9]) {
      const disk = new Disk([old, ...steps]);
      disk.changes = steps.map((_, index) => first + index * pace);
      const repository = openOn(disk);
      const given = await answerTo(textFrom(repository));
      expect([TEXT, "changed"], `at ${first}, then ${pace}`).toContain(given);
      disk.changes = [];
      disk.now = steps.length;
      expect(await answerTo(textFrom(repository)), `after ${first} and ${pace}`).toBe(TEXT);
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
  expect(await answerTo(textFrom(repository))).toBe(TEXT);
});

test("reads a pack again that got another size at the same time", async () => {
  const cut = repackedAs("a", (content) => content.slice(0, -30));
  const disk = new Disk([cut, repackedAs("a")]);
  disk.isTimeless = true;
  const repository = openOn(disk);
  expect(await answerTo(textFrom(repository))).toBe("damaged");
  disk.now = 1;
  expect(await answerTo(textFrom(repository))).toBe(TEXT);
});
