import { isObjectId, ObjectId } from "../protocol.ts";
import { MAX_BYTES } from "../text.ts";
import { contentOf, refuse, sha1, stateOf } from "./files.ts";
import { inflate, type GitObject } from "./inflate.ts";

/** Of one pack, and of all that are in memory. */
const MAX_PACKS = 2 ** 30;
/** Of all indexes together. */
const MAX_INDEXES = 2 ** 28;
/** Of all steps of one chain of deltas. A small pack can ask for far more. */
const MAX_WORK = 512 * 2 ** 20;
const MAX_KEPT = 32 * 2 ** 20;

/** https://git-scm.com/docs/pack-format */
const INDEX_V2 = "ff744f6300000002";
const PACK_V2 = "5041434b00000002";
const FAN_OUT = 8;
const NAMES = FAN_OUT + 256 * 4;
const [NAME, CRC, OFFSET, LONG_OFFSET, CHECKSUM] = [20, 4, 4, 8, 20];
const IS_LONG = 2 ** 31;
const TYPES: Readonly<Record<number, string>> = { 1: "commit", 2: "tree", 3: "blob", 4: "tag" };
const [NEAR_DELTA, NAMED_DELTA] = [6, 7];
const KINDS = new Set([...Object.keys(TYPES).map(Number), NEAR_DELTA, NAMED_DELTA]);

class Index {
  readonly #bytes: Uint8Array;
  readonly #view: DataView;
  readonly #count: number;

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    this.#count = this.#view.getUint32(NAMES - 4);
  }

  get packChecksum() {
    return this.#bytes.subarray(-2 * CHECKSUM, -CHECKSUM).toHex();
  }

  get #longOffsets() {
    return NAMES + this.#count * (NAME + CRC + OFFSET);
  }

  #nameAt(position: number) {
    const start = NAMES + position * NAME;
    return this.#bytes.subarray(start, start + NAME).toHex();
  }

  /** Where the names from this prefix on begin. */
  #positionOf(prefix: string) {
    let [low, high] = [0, this.#count];
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (this.#nameAt(middle) < prefix) low = middle + 1;
      else high = middle;
    }
    return low;
  }

  startingWith(prefix: string) {
    const names: ObjectId[] = [];
    for (let position = this.#positionOf(prefix); position < this.#count; position += 1) {
      const name = this.#nameAt(position);
      if (!name.startsWith(prefix)) break;
      names.push(ObjectId.make(name));
    }
    return names;
  }

  /** Undefined if the pack does not have the object. */
  offsetOf(id: ObjectId) {
    const position = this.#positionOf(id);
    if (position === this.#count || this.#nameAt(position) !== id) return undefined;
    const start = NAMES + this.#count * (NAME + CRC) + position * OFFSET;
    const offset = this.#view.getUint32(start);
    if (offset < IS_LONG) return offset;
    const long = this.#longOffsets + (offset - IS_LONG) * LONG_OFFSET;
    // No pack goes as far as the second one, so it is damage.
    return long < this.#bytes.length - 2 * CHECKSUM
      ? Number(this.#view.getBigUint64(long))
      : Number.MAX_SAFE_INTEGER;
  }
}

/** Seven bits in each byte, the lowest first. Undefined if it is cut, or longer than any size. */
function numberAt(bytes: Uint8Array, start: number) {
  let value = 0;
  for (let at = 0; at < 7; at += 1) {
    const byte = bytes[start + at];
    if (byte === undefined) return undefined;
    value += (byte & 0x7f) * 2 ** (7 * at);
    if (byte < 0x80) return { value, next: start + at + 1 };
  }
  return undefined;
}

/** The distance back to the base of a delta. */
function distanceAt(bytes: Uint8Array, start: number) {
  let value = -1;
  for (let next = start; next < start + 7; next += 1) {
    const byte = bytes[next];
    if (byte === undefined) return undefined;
    value = (value + 1) * 128 + (byte & 0x7f);
    if (byte < 0x80) return { value, next: next + 1 };
  }
  return undefined;
}

interface Entry {
  readonly type: number;
  readonly size: number;
  /** Where the packed bytes begin, or for a delta the name or the distance of its base. */
  readonly next: number;
}

function entryAt(pack: Uint8Array, start: number): Entry | undefined {
  const first = pack[start];
  if (first === undefined || !KINDS.has((first >> 4) & 7)) return undefined;
  const more = first < 0x80 ? { value: 0, next: start + 1 } : numberAt(pack, start + 1);
  return more && { type: (first >> 4) & 7, size: (first & 15) + more.value * 16, next: more.next };
}

/** What a delta makes from its base, or why it makes nothing. `room` is the most that it may make. */
function applied(delta: Uint8Array, base: Uint8Array, room: number) {
  const from = numberAt(delta, 0);
  const to = from && numberAt(delta, from.next);
  if (from?.value !== base.length || !to) return "damaged";
  if (to.value > room) return "too-large";
  let target: Uint8Array<ArrayBuffer> | undefined;
  let made = 0;
  let at = to.next;
  // Up to four bytes. A bit in `wanted` tells for each whether it is there, and not 0.
  const some = (wanted: number, count: number) => {
    let value = 0;
    for (let index = 0; index < count; index += 1) {
      if (((wanted >> index) & 1) === 0) continue;
      value += (delta[at] ?? 0) * 2 ** (8 * index);
      at += 1;
    }
    return value;
  };
  while (at < delta.length) {
    const code = delta[at] ?? 0;
    at += 1;
    const copies = code >= 0x80;
    const start = copies ? some(code, 4) : at;
    const size = copies ? some(code >> 4, 3) || 0x10000 : code;
    const source = copies ? base : delta;
    const isCut = at > delta.length || start + size > source.length;
    if (size === 0 || isCut || made + size > to.value) return "damaged";
    // The size can be wrong, so this waits for the first good step.
    target ??= new Uint8Array(to.value);
    target.set(source.subarray(start, start + size), made);
    made += size;
    if (!copies) at += size;
  }
  return made === to.value ? (target ?? new Uint8Array()) : "damaged";
}

/** Bases of deltas, because the next object often has the same ones. The oldest go first. */
class Bases {
  readonly #kept = new Map<string, GitObject>();
  #size = 0;

  get(key: string) {
    const found = this.#kept.get(key);
    if (!found) return undefined;
    this.#kept.delete(key);
    this.#kept.set(key, found);
    return found;
  }

  set(key: string, object: GitObject) {
    if (object.content.length > MAX_KEPT || this.#kept.has(key)) return;
    this.#kept.set(key, object);
    this.#size += object.content.length;
    for (const [oldest, { content }] of this.#kept) {
      if (this.#size <= MAX_KEPT) break;
      this.#kept.delete(oldest);
      this.#size -= content.length;
    }
  }
}

/** Loads once, but again after a failure. */
function kept<A>(load: () => Promise<A>) {
  let loaded: Promise<A> | undefined;
  return () => {
    loaded ??= load().catch((cause: unknown) => {
      loaded = undefined;
      return Promise.reject(cause);
    });
    return loaded;
  };
}

async function indexIn(file: File) {
  const bytes = await contentOf(file, MAX_INDEXES);
  const checksum = bytes.subarray(-CHECKSUM).toHex();
  if ((await sha1(bytes.subarray(0, -CHECKSUM))) !== checksum) return refuse("damaged");
  if (bytes.subarray(0, FAN_OUT).toHex() !== INDEX_V2) return refuse("unsupported-format");
  return new Index(bytes);
}

/** One pack with its index. The files are what they were at one look, or reading them fails. */
export class Pack {
  readonly #index: () => Promise<Index>;
  readonly #file: File;
  readonly #bases: Bases;
  readonly #makeRoom: (pack: Pack) => void;
  readonly #load = () => kept(() => contentOf(this.#file, MAX_PACKS));
  #content = this.#load();

  constructor(index: File, pack: File, bases: Bases, makeRoom: (pack: Pack) => void) {
    this.#index = kept(() => indexIn(index));
    this.#file = pack;
    this.#bases = bases;
    this.#makeRoom = makeRoom;
  }

  get size() {
    return this.#file.size;
  }

  /** Lets the content go. The next read loads it again. */
  forget() {
    this.#content = this.#load();
  }

  async startingWith(prefix: string) {
    return (await this.#index()).startingWith(prefix);
  }

  async read(id: ObjectId): Promise<GitObject | undefined> {
    const index = await this.#index();
    const offset = index.offsetOf(id);
    if (offset === undefined) return undefined;
    this.#makeRoom(this);
    const content = await this.#content();
    // For a moment, git can have the new pack and the old index under the same name.
    const checksum = content.subarray(-CHECKSUM).toHex();
    if (checksum !== index.packChecksum) return refuse("damaged");
    if (content.subarray(0, 8).toHex() !== PACK_V2) return refuse("unsupported-format");
    return this.#resolve(index, content, offset);
  }

  #resolve(index: Index, pack: Uint8Array, offset: number) {
    const keyOf = (start: number) => `${index.packChecksum} ${start}`;
    const deltas = new Map<number, Uint8Array>();
    let room = MAX_WORK;
    let start = offset;
    let found = this.#bases.get(keyOf(start));
    while (!found) {
      const entry = entryAt(pack, start);
      if (!entry || deltas.has(start)) return refuse("damaged");
      const { type, size, next } = entry;
      room -= size;
      if (size > MAX_BYTES || room < 0) return refuse("too-large");
      const near = type === NEAR_DELTA ? distanceAt(pack, next) : undefined;
      const named = type === NAMED_DELTA ? { next: next + NAME } : undefined;
      const packed = inflate(pack.subarray((near ?? named)?.next ?? next), size);
      if (!packed) return refuse("damaged");
      const name = TYPES[type];
      if (name !== undefined) {
        found = { type: name, content: packed };
        break;
      }
      deltas.set(start, packed);
      const id = pack.subarray(next, next + NAME).toHex();
      const base = near ? start - near.value : isObjectId(id) && index.offsetOf(id);
      // A pack on disk holds all its bases.
      if (typeof base !== "number" || base < 0) return refuse("damaged");
      start = base;
      found = this.#bases.get(keyOf(start));
    }
    if (deltas.size > 0) this.#bases.set(keyOf(start), found);
    for (const [at, delta] of [...deltas].toReversed()) {
      const content = applied(delta, found.content, Math.min(room, MAX_BYTES));
      if (typeof content === "string") return refuse(content);
      room -= content.length;
      found = { type: found.type, content };
      this.#bases.set(keyOf(at), found);
    }
    return Promise.resolve(found);
  }
}

/** The packs of the last look. One that did not change keeps what it holds in memory. */
export class Packs {
  readonly #bases = new Bases();
  #known = new Map<string, Pack>();
  /** The packs whose content is in memory. The one that was used last comes first. */
  #loaded: readonly Pack[] = [];

  get known() {
    return this.#known.values();
  }

  readonly #makeRoom = (used: Pack) => {
    let size = 0;
    this.#loaded = [used, ...this.#loaded.filter((pack) => pack !== used)].filter((pack) => {
      size += pack.size;
      if (size <= MAX_PACKS || pack === used) return true;
      pack.forget();
      return false;
    });
  };

  /** The packs among these files. Git writes a pack before its index. */
  update(files: ReadonlyMap<string, File>) {
    let size = 0;
    for (const [name, file] of files) if (name.endsWith(".idx")) size += file.size;
    if (size > MAX_INDEXES) return refuse("too-large");
    const known = new Map<string, Pack>();
    for (const [name, index] of files) {
      const pack = files.get(name.replace(/idx$/u, "pack"));
      if (!name.endsWith(".idx") || !pack) continue;
      const key = `${name} ${stateOf(index)} ${stateOf(pack)}`;
      known.set(key, this.#known.get(key) ?? new Pack(index, pack, this.#bases, this.#makeRoom));
    }
    this.#known = known;
    const packs = [...known.values()];
    this.#loaded = this.#loaded.filter((pack) => packs.includes(pack));
    return Promise.resolve(packs);
  }
}
