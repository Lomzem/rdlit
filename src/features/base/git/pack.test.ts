import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { Effect } from "effect";
import { Git, roundsOf, scratch } from "../../../../tests/base/git.ts";
import { answerTo, Disk, handlesOn, snapshotOf } from "../../../../tests/base/moments.ts";
import { createRandomRepository } from "../../../../tests/base/random-repository.ts";
import { ObjectId } from "../protocol.ts";
import { Objects } from "./objects.ts";
import { Packs } from "./pack.ts";

const LIMIT = 128 * 2 ** 20;
const CHECKSUM = 20;
const [BLOB, NEAR_DELTA, NAMED_DELTA] = [3, 6, 7];

const directory = scratch("pack");
afterAll(() => rmSync(directory, { recursive: true }));

async function objectsOf(git: Git) {
  const [root] = handlesOn(new Disk([snapshotOf(git.directory)]), "");
  return new Objects(await root.getDirectoryHandle(".git"), new Packs());
}

test("gives each object of a pack as git does", async () => {
  // Names of bases instead of distances, and offsets of 8 bytes, as in a pack of more than 2 GiB.
  const options = [
    ["--depth=4000", "--window=20"],
    ["--depth=60", "--window=60"],
  ].slice(0, roundsOf(1, 2));
  for (const [seed, depth] of options.entries()) {
    const { git } = createRandomRepository(join(directory, `random-${seed}`), seed * 5);
    git.run("config", "repack.useDeltaBaseOffset", String(seed === 1));
    git.run("repack", "-adfq", ...depth);
    const packs = join(git.directory, ".git/objects/pack");
    const [pack = ""] = readdirSync(packs).filter((name) => name.endsWith(".pack"));
    rmSync(join(packs, pack.replace(/pack$/u, "idx")));
    git.run("index-pack", "--index-version=2,0x40", join(packs, pack));
    const objects = await objectsOf(git);
    const format = "--batch-check=%(objectname) %(objecttype) %(deltabase)";
    const known = git.run("cat-file", "--batch-all-objects", format).split("\n");
    expect(known.filter((line) => !line.endsWith("0".repeat(40))).length).toBeGreaterThan(10);
    for (const line of known) {
      const [id = "", type = ""] = line.split(" ");
      const { type: given, content } = await Effect.runPromise(objects.read(ObjectId.make(id)));
      expect(given).toBe(type);
      expect(Buffer.from(content).equals(git.bytes(["cat-file", type, id])), id).toBe(true);
    }
    const [first = ""] = known;
    expect(await answerTo(objects.expand(first.slice(0, 4)))).toEqual(
      git
        .run("rev-parse", `--disambiguate=${first.slice(0, 4)}`)
        .split("\n")
        .map((id) => ObjectId.make(id)),
    );
  }
});

function numberOf(value: number): number[] {
  return value < 0x80 ? [value] : [(value % 0x80) + 0x80, ...numberOf(Math.floor(value / 0x80))];
}

/** https://git-scm.com/docs/pack-format */
function entryOf(type: number, size: number, content: Buffer, base: Uint8Array = Buffer.of()) {
  const [low, rest] = [size % 16, Math.floor(size / 16)];
  const header = rest === 0 ? [type * 16 + low] : [0x80 + type * 16 + low, ...numberOf(rest)];
  return Buffer.concat([Buffer.from(header), base, deflateSync(content)]);
}

function deltaOf(from: number, to: number, ...steps: number[]) {
  return Buffer.from([...numberOf(from), ...numberOf(to), ...steps]);
}

function idOf(content: Uint8Array) {
  const whole = Buffer.concat([Buffer.from(`blob ${content.length}\0`), content]);
  return createHash("sha1").update(whole).digest("hex");
}

function closed(content: Buffer) {
  return Buffer.concat([content, createHash("sha1").update(content).digest()]);
}

/** The files of a pack with these entries. */
function packOf(entries: ReadonlyMap<string, Buffer>) {
  const count = Buffer.alloc(4);
  count.writeUInt32BE(entries.size);
  const pack = closed(Buffer.concat([Buffer.from("PACK\0\0\0\u0002"), count, ...entries.values()]));
  let start = 12;
  const offsets = [...entries].map(([id, entry]) => {
    const offset = Buffer.alloc(4);
    offset.writeUInt32BE(start);
    start += entry.length;
    return { id, offset };
  });
  offsets.sort((one, other) => (one.id < other.id ? -1 : 1));
  const fanOut = Buffer.alloc(256 * 4);
  for (let first = 0; first < 256; first += 1) {
    const below = offsets.filter(({ id }) => Number.parseInt(id.slice(0, 2), 16) <= first);
    fanOut.writeUInt32BE(below.length, first * 4);
  }
  const index = closed(
    Buffer.concat([
      Buffer.from("ff744f6300000002", "hex"),
      fanOut,
      ...offsets.map(({ id }) => Buffer.from(id, "hex")),
      Buffer.alloc(4 * entries.size),
      ...offsets.map(({ offset }) => offset),
      pack.subarray(-CHECKSUM),
    ]),
  );
  return { pack, index };
}

let made = 0;
async function readFrom(entries: ReadonlyMap<string, Buffer>, wanted: string) {
  const git = Git.init(join(directory, String((made += 1))));
  const { pack, index } = packOf(entries);
  git.write(".git/objects/pack/pack-a.pack", pack);
  git.write(".git/objects/pack/pack-a.idx", index);
  const objects = await objectsOf(git);
  const given = await answerTo(objects.read(ObjectId.make(wanted)));
  return typeof given === "string" ? given : Buffer.from(given.content);
}

/** A chain of deltas on one blob, which ends with the object `id`. */
function chainOf(base: Buffer, deltas: readonly Buffer[], id: string) {
  const entries = [entryOf(BLOB, base.length, base)];
  for (const delta of deltas) {
    const { length } = entries.at(-1) ?? Buffer.of();
    const back = length < 0x80 ? [length] : [0x7f + (length >> 7), length & 0x7f];
    entries.push(entryOf(NEAR_DELTA, delta.length, delta, Buffer.from(back)));
  }
  const nameOf = (index: number) =>
    index === deltas.length ? id : index.toString(16).padStart(40, "0");
  return new Map(entries.map((entry, index) => [nameOf(index), entry]));
}

test("reads a chain of deltas as long as git makes one, but not one of too much work", async () => {
  const text = Buffer.from("hello");
  const same = Array.from({ length: 4095 }, () => deltaOf(5, 5, 0x90, 5));
  expect(await readFrom(chainOf(text, same, idOf(text)), idOf(text))).toEqual(text);

  const size = 2 ** 21;
  const copies = Array.from({ length: 32 }, () => 0x80);
  const large = Array.from({ length: 1000 }, (_, link) =>
    deltaOf(link === 0 ? 2 ** 16 : size, size, ...copies),
  );
  const zeros = Buffer.alloc(size);
  const read = (links: number) =>
    readFrom(chainOf(zeros.subarray(0, 2 ** 16), large.slice(0, links), idOf(zeros)), idOf(zeros));
  expect(await read(50)).toEqual(zeros);
  expect(await read(1000)).toBe("too-large");
});

test("keeps nothing of an old pack that it meets with a new index", async () => {
  const texts = ["hello", "world"].map((text) => Buffer.from(text));
  const [old, next] = texts.map((text) =>
    packOf(chainOf(text, [deltaOf(5, 5, 0x90, 5)], idOf(text))),
  );
  const wanted = ObjectId.make(idOf(Buffer.from("world")));
  const packs = new Packs();
  const read = (index: Buffer | undefined, pack: Buffer | undefined, lastModified: number) => {
    const [known] = packs.update(
      new Map([
        ["a.idx", new File([new Uint8Array(index ?? [])], "a.idx")],
        ["a.pack", new File([new Uint8Array(pack ?? [])], "a.pack", { lastModified })],
      ]),
    );
    return known?.read(wanted);
  };
  expect(old?.pack.length).toBe(next?.pack.length ?? 0);
  await read(next?.index, old?.pack, 1)?.catch(() => undefined);
  const object = await read(next?.index, next?.pack, 2);
  expect(Buffer.from(object?.content ?? []).toString()).toBe("world");
});

function inUse() {
  return process.memoryUsage().arrayBuffers;
}

/** The most memory in use at any time of a task. */
async function memoryOf<A>(task: () => Promise<A>) {
  const before = inUse();
  let most = before;
  const timer = setInterval(() => (most = Math.max(most, inUse())), 1);
  const result = await task();
  clearInterval(timer);
  return { result, memory: Math.max(most, inUse()) - before };
}

test("refuses an object that is not what its pack tells", async () => {
  const [one, two] = ["1".repeat(40), "2".repeat(40)];
  const [first, second] = [Buffer.from(one, "hex"), Buffer.from(two, "hex")];
  const same = deltaOf(5, 5, 0x90, 5);
  const text = Buffer.from("hello");
  const withDelta = (delta: Buffer) =>
    new Map([
      [one, entryOf(NAMED_DELTA, delta.length, delta, second)],
      [two, entryOf(BLOB, 5, text)],
    ]);
  const cases: readonly [string, ReadonlyMap<string, Buffer>, string][] = [
    [
      "circle",
      new Map([
        [one, entryOf(NAMED_DELTA, 4, same, second)],
        [two, entryOf(NAMED_DELTA, 4, same, first)],
      ]),
      "damaged",
    ],
    ["base in no pack", new Map([[one, entryOf(NAMED_DELTA, 4, same, second)]]), "damaged"],
    [
      "base before the pack",
      new Map([[one, entryOf(NEAR_DELTA, 4, same, Buffer.of(0x7f))]]),
      "damaged",
    ],
    ["other text", new Map([[one, entryOf(BLOB, 5, text)]]), "damaged"],
    ["longer text", new Map([[one, entryOf(BLOB, 4, text)]]), "damaged"],
    ["shorter text", new Map([[one, entryOf(BLOB, 6, text)]]), "damaged"],
    ["unknown type", new Map([[one, entryOf(5, 5, text)]]), "damaged"],
    ["large text", new Map([[one, entryOf(BLOB, LIMIT + 1, text)]]), "too-large"],
    ["size above 4 GiB", new Map([[one, entryOf(BLOB, 2 ** 33 + 5, text)]]), "too-large"],
    ["size without an end", new Map([[one, Buffer.alloc(1000, 0xff)]]), "damaged"],
    ["large delta", withDelta(deltaOf(5, LIMIT + 1)), "too-large"],
    ["delta without steps", withDelta(deltaOf(5, LIMIT)), "damaged"],
    ["delta of another base", withDelta(deltaOf(6, 5, 0x90, 5)), "damaged"],
    ["delta that adds nothing", withDelta(deltaOf(5, 5, 0, 0x90, 5)), "damaged"],
    ["delta that reads after the base", withDelta(deltaOf(5, 5, 0x91, 1, 5)), "damaged"],
    ["delta that ends in a step", withDelta(deltaOf(5, 5, 0x90)), "damaged"],
    ["delta that makes more", withDelta(deltaOf(5, 5, 0x90, 5, 1, 65)), "damaged"],
  ];
  for (const [name, entries, reason] of cases) {
    const { result, memory } = await memoryOf(() => readFrom(entries, one));
    expect(String(result), name).toBe(reason);
    expect(memory, name).toBeLessThan(LIMIT / 2);
  }
});
