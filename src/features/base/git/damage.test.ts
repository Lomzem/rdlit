import { afterAll, beforeAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { rmSync } from "node:fs";
import { Effect, Result } from "effect";
import { Git, scratch } from "../../../../tests/base/git.ts";
import {
  Disk,
  DiskDirectoryHandle,
  DiskFileHandle,
  snapshotOf,
} from "../../../../tests/base/moments.ts";
import type { Version } from "../protocol.ts";
import { Repository } from "./repository.ts";

const FILE = "regs.rdl";
const HEAD = { ref: "HEAD" };
/** https://git-scm.com/docs/pack-format#_version_2_pack_idx_files_support_packs_larger_than_4_gib_and */
const NAMES = 8 + 256 * 4;
const [NAME, CRC, OFFSET, CHECKSUM] = [20, 4, 4, 20];

let git: Git;
beforeAll(() => {
  git = Git.init(scratch("damage"));
  git.commit({ [FILE]: "one" });
  git.commit({ [FILE]: "two" });
  git.run("repack", "-adq");
  git.run("prune-packed");
});
afterAll(() => rmSync(git.directory, { recursive: true }));

async function readWith(damage: (index: Buffer) => Buffer, version: Version = HEAD) {
  const files = [...snapshotOf(git.directory)].map(
    ([path, content]) =>
      [
        path,
        content && path.endsWith(".idx") ? new Uint8Array(damage(Buffer.from(content))) : content,
      ] as const,
  );
  const disk = new Disk([new Map(files)]);
  const repository = new Repository(
    new DiskDirectoryHandle(disk, ""),
    new DiskFileHandle(disk, FILE),
  );
  const result = await Effect.runPromise(Effect.result(repository.read(version)));
  return Result.isSuccess(result) ? result.success.text : result.failure.reason;
}

function entryOf(index: Buffer, revision: string) {
  const name = Buffer.from(git.run("rev-parse", revision), "hex");
  const count = index.readUInt32BE(NAMES - 4);
  const entry = (index.indexOf(name, NAMES) - NAMES) / NAME;
  return { name: NAMES + entry * NAME, offset: NAMES + count * (NAME + CRC) + entry * OFFSET };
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
    const checksum = createHash("sha1").update(index.subarray(0, -CHECKSUM)).digest();
    return Buffer.concat([index.subarray(0, -CHECKSUM), checksum]);
  });
  expect(swapped).toBe("damaged");
});

test("does not call an object missing when only its index is damaged", async () => {
  const commit = git.run("rev-parse", "HEAD~1");
  expect(await readWith((index) => index, { commit })).toBe("one");
  expect(await readWith(hide, { commit })).toBe("damaged");
  expect(await readWith(hide, { commit: commit.slice(0, 8) })).toBe("damaged");
});
