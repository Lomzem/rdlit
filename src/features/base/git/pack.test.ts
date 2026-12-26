import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { Effect } from "effect";
import { Git, roundsOf, scratch, thorough } from "../../../../tests/base/git.ts";
import { answerTo, Disk, handlesOn, snapshotOf } from "../../../../tests/base/moments.ts";
import { createRandomRepository } from "../../../../tests/base/random-repository.ts";
import { ObjectId } from "../protocol.ts";
import { Objects } from "./objects.ts";
import { Packs } from "./pack.ts";

// Each test starts git many times, which is slow on a busy machine.
setDefaultTimeout(60_000);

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
    const ids = known.map((line) => line.slice(0, line.indexOf(" ")));
    const shown = git.bytes(["cat-file", "--batch"], ids.map((id) => `${id}\n`).join(""));
    let at = 0;
    for (const id of ids) {
      const { type, content } = await Effect.runPromise(objects.read(ObjectId.make(id)));
      const object = Buffer.concat([
        Buffer.from(`${id} ${type} ${content.length}\n`),
        content,
        Buffer.from("\n"),
      ]);
      expect(shown.subarray(at, at + object.length).equals(object), id).toBe(true);
      at += object.length;
    }
    expect(at).toBe(shown.length);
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
function packOf(entries: ReadonlyMap<string, Buffer>, version = 2) {
  const count = Buffer.alloc(4);
  count.writeUInt32BE(entries.size);
  const pack = closed(
    Buffer.concat([
      Buffer.from(`PACK\0\0\0${String.fromCharCode(version)}`),
      count,
      ...entries.values(),
    ]),
  );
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
async function readFrom(entries: ReadonlyMap<string, Buffer>, wanted: string, version = 2) {
  const git = Git.init(join(directory, String((made += 1))));
  const { pack, index } = packOf(entries, version);
  git.write(".git/objects/pack/pack-a.pack", pack);
  git.write(".git/objects/pack/pack-a.idx", index);
  const objects = await objectsOf(git);
  const given = await answerTo(objects.read(ObjectId.make(wanted)));
  return typeof given === "string" ? given : Buffer.from(given.content);
}

/** Each byte before the last one stands for one more than its bits say. */
function distanceOf(value: number, last = 0): number[] {
  const byte = (value % 0x80) + last;
  return value < 0x80 ? [byte] : [...distanceOf(Math.floor(value / 0x80) - 1, 0x80), byte];
}

/** A chain of deltas on one blob, which ends with the object `id`. */
function chainOf(base: Buffer, deltas: readonly Buffer[], id: string) {
  const entries = [entryOf(BLOB, base.length, base)];
  for (const delta of deltas) {
    const back = Buffer.from(distanceOf(entries.at(-1)?.length ?? 0));
    entries.push(entryOf(NEAR_DELTA, delta.length, delta, back));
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
  // Git copies 64 KiB for no size, and 128 KiB for a 2 in the third byte of the size.
  const copies = Array.from({ length: 8 }, () => [0x80, 0x80, 0xc0, 2]).flat();
  const large = Array.from({ length: 1000 }, (_, link) =>
    deltaOf(link === 0 ? 2 ** 17 : size, size, ...copies),
  );
  const zeros = Buffer.alloc(size);
  const read = (links: number) =>
    readFrom(chainOf(zeros.subarray(0, 2 ** 17), large.slice(0, links), idOf(zeros)), idOf(zeros));
  expect(await read(50)).toEqual(zeros);
  expect(await read(1000)).toBe("too-large");
});

interface PackFiles {
  readonly pack: Buffer;
  readonly index: Buffer;
}

function filesOf(name: string, { pack, index }: PackFiles, lastModified = 0) {
  return [
    [`${name}.idx`, new File([new Uint8Array(index)], "idx")],
    [`${name}.pack`, new File([new Uint8Array(pack)], "pack", { lastModified })],
  ] as const;
}

/** A delta at the same place in packs of the same size. */
function similarPacks(...texts: string[]) {
  return texts.map((text) => {
    const content = Buffer.from(text);
    const id = ObjectId.make(idOf(content));
    return { id, text, ...packOf(chainOf(content, [deltaOf(5, 5, 0x90, 5)], id)) };
  });
}

test("does not mix up the bases of two packs", async () => {
  const packs = similarPacks("hello", "world", "again");
  const known = await new Packs().update(
    new Map(packs.flatMap((files, name) => filesOf(String(name), files))),
  );
  for (const { id, text } of [...packs, ...packs]) {
    const found = await Promise.all(known.map((pack) => pack.read(id)));
    expect(
      found.flatMap((object) => (object ? [Buffer.from(object.content).toString()] : [])),
    ).toEqual([text]);
  }
});

test("lets the pack go that was not used for the longest time", async () => {
  const loads: string[] = [];
  class LargeFile extends File {
    override get size() {
      return 400 * 2 ** 20;
    }

    override arrayBuffer() {
      loads.push(this.name);
      return super.arrayBuffer();
    }
  }
  const packs = similarPacks("hello", "world", "again");
  const files = packs.flatMap(({ index, pack }, name) => [
    [`${name}.idx`, new File([new Uint8Array(index)], "idx")] as const,
    [`${name}.pack`, new LargeFile([new Uint8Array(pack)], String(name))] as const,
  ]);
  const known = await new Packs().update(new Map(files));
  // Two of these fit into the limit of 1 GiB.
  for (const name of [0, 1, 0, 2, 0, 1]) {
    const { id = ObjectId.make(""), text } = packs[name] ?? {};
    const object = await known[name]?.read(id);
    expect(Buffer.from(object?.content ?? []).toString()).toBe(text ?? "");
  }
  expect(loads.join()).toBe("0,1,2,1");
});

test("keeps nothing of an old pack that it meets with a new index", async () => {
  const [old, next] = similarPacks("hello", "world");
  const wanted = ObjectId.make(idOf(Buffer.from("world")));
  const packs = new Packs();
  const read = async (index: Buffer = Buffer.of(), pack: Buffer = Buffer.of(), time = 0) => {
    const [known] = await packs.update(new Map(filesOf("a", { index, pack }, time)));
    return known?.read(wanted);
  };
  expect(old?.pack.length).toBe(next?.pack.length ?? 0);
  await read(next?.index, old?.pack, 1).catch(() => undefined);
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

/** Blocks without content are valid, and a stream can have many. */
const emptyBlocks = (count: number) => Buffer.from("000000ffff".repeat(count), "hex");
const ZLIB = Buffer.from("7801", "hex");

/** 32 MiB that make 32 GiB: a block in which each two zero bits stand for 258 bytes. */
const ENDLESS = Buffer.concat([
  Buffer.from("789cedc0810000000080a0fda917a9", "hex"),
  Buffer.alloc(2 ** 25),
]);

test("reads an object after many blocks without content", async () => {
  for (const text of ["", "hello", "hello".repeat(5000)]) {
    const content = Buffer.from(text);
    const packed = Buffer.concat([ZLIB, emptyBlocks(10_000), deflateSync(content).subarray(2)]);
    const entry = Buffer.concat([
      entryOf(BLOB, content.length, Buffer.of()).subarray(0, -deflateSync(Buffer.of()).length),
      packed,
    ]);
    expect(await readFrom(new Map([[idOf(content), entry]]), idOf(content))).toEqual(content);
  }
});

/** `made` is what a reader gives that does not see the fault. Its hash is the name of the object. */
interface Fault {
  readonly entries: (id: string) => ReadonlyMap<string, Buffer>;
  readonly made?: Uint8Array;
  readonly reason?: string;
}

const TEXT = Buffer.from("hello");
const OTHER = "2".repeat(40);

function blobOf(size: number, content = deflateSync(TEXT), type = BLOB) {
  const header = entryOf(type, size, Buffer.of()).subarray(0, -deflateSync(Buffer.of()).length);
  return (id: string) => new Map([[id, Buffer.concat([header, content])]]);
}

function deltaOn(delta: Buffer, base = TEXT) {
  return (id: string) =>
    new Map([
      [id, entryOf(NAMED_DELTA, delta.length, delta, Buffer.from(OTHER, "hex"))],
      [OTHER, entryOf(BLOB, base.length, base)],
    ]);
}

const same = deltaOf(5, 5, 0x90, 5);
const FAULTS: Readonly<Record<string, Fault>> = {
  circle: {
    entries: (id) =>
      new Map([
        [id, entryOf(NAMED_DELTA, 4, same, Buffer.from(OTHER, "hex"))],
        [OTHER, entryOf(NAMED_DELTA, 4, same, Buffer.from(id, "hex"))],
      ]),
  },
  "base in no pack": {
    entries: (id) => new Map([[id, entryOf(NAMED_DELTA, 4, same, Buffer.from(OTHER, "hex"))]]),
  },
  "base before the pack": {
    entries: (id) => new Map([[id, entryOf(NEAR_DELTA, 4, same, Buffer.of(0x7f))]]),
  },
  "other text": { entries: blobOf(5), made: Buffer.from("world") },
  "longer text": { entries: blobOf(4), made: Buffer.from("hell") },
  "shorter text": { entries: blobOf(6), made: Buffer.from("hello\0") },
  "unknown type": { entries: blobOf(LIMIT + 1, undefined, 5) },
  "large text": { entries: blobOf(LIMIT + 1), reason: "too-large" },
  "size above 4 GiB": { entries: blobOf(2 ** 33 + 5), reason: "too-large" },
  "size without an end": { entries: (id) => new Map([[id, Buffer.alloc(1000, 0xb0)]]) },
  "large delta": { entries: deltaOn(deltaOf(5, LIMIT + 1)), reason: "too-large" },
  "delta without steps": { entries: deltaOn(deltaOf(5, LIMIT)) },
  "delta of another base": { entries: deltaOn(deltaOf(6, 5, 0x90, 5)) },
  "delta that adds nothing": { entries: deltaOn(deltaOf(5, 5, 0, 0x90, 5)) },
  "delta that reads after the base": {
    entries: deltaOn(deltaOf(5, 5, 0x91, 1, 5)),
    made: Buffer.from("ello\0"),
  },
  "delta that ends in the size of a copy": {
    entries: deltaOn(deltaOf(2 ** 16, 2 ** 16, 0x90), Buffer.alloc(2 ** 16)),
    made: Buffer.alloc(2 ** 16),
  },
  "delta that ends in the start of a copy": {
    entries: deltaOn(deltaOf(2 ** 16, 2 ** 16, 0x81), Buffer.alloc(2 ** 16)),
    made: Buffer.alloc(2 ** 16),
  },
  "delta that ends in a size": {
    entries: deltaOn(Buffer.of(5, 0x80)),
    made: Buffer.of(),
  },
  "delta that makes more": { entries: deltaOn(deltaOf(5, 5, 0x90, 5, 1, 65)) },
  "delta that makes less": {
    entries: deltaOn(deltaOf(5, 6, 0x90, 5)),
    made: Buffer.from("hello\0"),
  },
};

test.each(Object.entries(FAULTS))(
  "refuses an object that is not what its pack tells: %s",
  async (_, { entries, made: content = TEXT, reason = "damaged" }) => {
    const id = idOf(content);
    const { result, memory } = await memoryOf(() => readFrom(entries(id), id));
    expect(String(result)).toBe(reason);
    expect(memory).toBeLessThan(LIMIT / 2);
  },
);

test("reads only packs of version 2", async () => {
  const [id, entries] = [idOf(TEXT), blobOf(5)(idOf(TEXT))];
  expect(await readFrom(entries, id)).toEqual(TEXT);
  expect(await readFrom(entries, id, 3)).toBe("unsupported-format");
});

test.each([
  ["before a long rest of the pack", blobOf(6), Buffer.alloc(48 * 2 ** 20)],
  ["without an end", blobOf(2 ** 19, ENDLESS), Buffer.of()],
] as const)("refuses a text of a wrong size at once %s", async (_, entries, rest) => {
  const id = idOf(TEXT);
  const start = performance.now();
  expect(await readFrom(new Map([...entries(id), [OTHER, rest]]), id)).toBe("damaged");
  expect(performance.now() - start).toBeLessThan(5000);
});

test.if(thorough)("counts the deltas themselves as work", async () => {
  // The base is damaged too, so only a reader without this limit gets as far as that.
  const delta = Buffer.alloc(LIMIT);
  const chain = chainOf(TEXT, [delta, delta, delta, delta, delta], idOf(TEXT));
  const [first = ""] = chain.keys();
  chain.set(first, Buffer.alloc(chain.get(first)?.length ?? 0));
  expect(await readFrom(chain, idOf(TEXT))).toBe("too-large");
});

test("finds an object beside a pack that it cannot read", async () => {
  const git = Git.init(join(directory, "unrelated"));
  const text = (id: string) => git.bytes(["cat-file", "blob", id]).toString();
  const one = git.commit({ "a.rdl": "one" });
  git.run("repack", "-dq");
  git.commit({ "a.rdl": "two" });
  git.run("-c", "pack.indexVersion=1", "repack", "-dq");
  const loose = git.commit({ "a.rdl": "three" });
  const files = snapshotOf(git.directory);
  // The browser gives the files of a folder in any order.
  for (const snapshot of [files, new Map([...files].toReversed())]) {
    const disk = new Disk([snapshot]);
    disk.isSorted = true;
    const [root] = handlesOn(disk, "");
    const objects = new Objects(await root.getDirectoryHandle(".git"), new Packs());
    for (const commit of [one, loose, one]) {
      const id = ObjectId.make(git.run("rev-parse", `${commit}:a.rdl`));
      const object = await Effect.runPromise(objects.read(id));
      expect(Buffer.from(object.content).toString()).toBe(text(id));
    }
    const two = ObjectId.make(git.run("rev-parse", "HEAD~1:a.rdl"));
    expect(await answerTo(objects.read(two))).toBe("unsupported-format");
  }
});

test("calls an offset outside of its table damaged", async () => {
  const git = Git.init(join(directory, "offsets"));
  git.commit({ "a.rdl": "one" });
  git.run("repack", "-adq");
  const path = [...snapshotOf(git.directory).keys()].find((name) => name.endsWith(".idx")) ?? "";
  const index = Buffer.from(snapshotOf(git.directory).get(path) ?? []);
  const id = ObjectId.make(git.run("rev-parse", "HEAD"));
  const count = index.readUInt32BE(8 + 255 * 4);
  for (let row = 0; row < count; row += 1) {
    index.writeUInt32BE(2 ** 31 + 7, 8 + 256 * 4 + count * 24 + row * 4);
  }
  rmSync(join(git.directory, path));
  git.write(path, closed(index.subarray(0, -CHECKSUM)));
  expect(await answerTo((await objectsOf(git)).read(id))).toBe("damaged");
});
