import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Effect, Result } from "effect";
import { thorough } from "./git.ts";

/** File operations between two steps of git. A slower one lets each look at the packs end. */
export const SLOWEST_PACE = thorough ? 16 : 6;

/** The files by path. A directory has no content. */
export type Snapshot = ReadonlyMap<string, Uint8Array<ArrayBuffer> | undefined>;

export function snapshotOf(directory: string): Snapshot {
  const entries = readdirSync(directory, { recursive: true, withFileTypes: true });
  return new Map(
    entries.map((entry) => {
      const path = join(entry.parentPath, entry.name);
      const content = entry.isFile() ? new Uint8Array(readFileSync(path)) : undefined;
      return [path.slice(directory.length + 1), content];
    }),
  );
}

/**
 * Git writes an object before its ref, and a pack before its index. It deletes the index first, and
 * the directory of a loose object last.
 */
const ORDER = [
  /\.pack$|\.rev$|objects\/..(?:\/|$)/u,
  /\.idx$/u,
  /objects\/info/u,
  /packed-refs$/u,
  /./u,
];
const DELETION = [/\.idx$/u, /\/pack\//u, /objects\/..\//u, /objects\/../u, /./u];

function rankIn(order: readonly RegExp[], path: string) {
  return order.findIndex((kind) => kind.test(path));
}

/** What another program can see while git goes from one snapshot to the next. */
export function* stepsBetween(before: Snapshot, after: Snapshot): Generator<Snapshot> {
  const now = new Map(before);
  for (const rank of ORDER.keys()) {
    const written = [...after].filter(
      ([path, content]) =>
        rankIn(ORDER, path) === rank &&
        (!now.has(path) || Buffer.compare(now.get(path) ?? Buffer.of(), content ?? Buffer.of())),
    );
    for (const [path, content] of written) now.set(path, content);
    if (written.length > 0) yield new Map(now);
  }
  for (const rank of DELETION.keys()) {
    const deleted = [...now.keys()].filter(
      (path) => !after.has(path) && rankIn(DELETION, path) === rank,
    );
    for (const path of deleted) now.delete(path);
    if (deleted.length > 0) yield new Map(now);
  }
}

export interface Operation {
  readonly kind: "find" | "list" | "open" | "read";
  readonly path: string;
}

/** A disk that changes, or that the browser closes, right before a chosen file operation. */
export class Disk {
  operations = 0;
  now = 0;
  /** The operations at which the disk goes to its next state. */
  changes: number[] = [];
  closesAt = Infinity;
  /** The operating system does not let the browser read these. */
  readonly locked = new Set<string>();
  /** Another number is another folder at the same path. */
  folder = 0;
  /** The clock of the disk stands still. */
  isTimeless = false;
  /** Chromium lists the same directory in another order each time. */
  isSorted = false;
  /** An operation waits for this. */
  gate: (operation: Operation) => Promise<void> = () => Promise.resolve();
  readonly #written = new Map<Uint8Array, number>();
  /** The directories whose next listing goes backwards. */
  readonly #listed = new Set<string>();

  constructor(readonly states: readonly Snapshot[]) {}

  at(path: string) {
    return this.states[this.now]?.get(path);
  }

  /** Another content was written at another time. */
  timeOf(content: Uint8Array) {
    if (this.isTimeless) return 0;
    const time = this.#written.get(content) ?? this.#written.size;
    this.#written.set(content, time);
    return time;
  }

  has(path: string) {
    return path === "" || this.states[this.now]?.has(path) === true;
  }

  childrenOf(path: string) {
    const prefix = path === "" ? "" : `${path}/`;
    return [...(this.states[this.now]?.keys() ?? [])].filter(
      (child) => child.startsWith(prefix) && !child.slice(prefix.length).includes("/"),
    );
  }

  listingOf(path: string) {
    const children = this.childrenOf(path);
    if (this.isSorted) return children;
    const first = this.operations % (children.length || 1);
    const listing = [...children.slice(first), ...children.slice(0, first)];
    // The first file can be the same again, but each listing goes the other way than the last one.
    if (this.#listed.delete(path)) return listing.toReversed();
    this.#listed.add(path);
    return listing;
  }

  async operate(operation: Operation) {
    await this.gate(operation);
    this.step();
  }

  step() {
    this.operations += 1;
    while ((this.changes[0] ?? Infinity) <= this.operations) {
      this.changes.shift();
      this.now = Math.min(this.now + 1, this.states.length - 1);
    }
    if (this.operations >= this.closesAt) throw new DOMException("closed", "NotAllowedError");
  }
}

class DiskFile extends File {
  readonly #read: () => Promise<Uint8Array<ArrayBuffer>>;

  constructor(
    content: Uint8Array<ArrayBuffer>,
    lastModified: number,
    read: () => Promise<Uint8Array<ArrayBuffer>>,
  ) {
    super([content], "file", { lastModified });
    this.#read = read;
  }

  override async arrayBuffer() {
    return (await this.#read()).slice().buffer;
  }
}

class Entry {
  readonly #folder: number;

  constructor(
    protected readonly disk: Disk,
    readonly path: string,
  ) {
    this.#folder = disk.folder;
  }

  get name() {
    return this.path.slice(this.path.lastIndexOf("/") + 1);
  }

  protected async reach(kind: Operation["kind"], path = this.path) {
    await this.disk.operate({ kind, path });
    if (this.path !== "" && this.#folder !== this.disk.folder) {
      throw new DOMException(this.path, "NotFoundError");
    }
  }

  /** Chromium looks whether something is there, and then for its kind, size and time. */
  protected look(path = this.path) {
    this.disk.step();
    if (!this.disk.has(path)) throw new DOMException(path, "InvalidStateError");
    return this.disk.at(path);
  }

  isSameEntry(other: FileSystemHandle) {
    return Promise.resolve(other instanceof Entry && other.path === this.path);
  }
}

function unused(): never {
  throw new Error("The feature must only read");
}

class DiskFileHandle extends Entry implements FileSystemFileHandle {
  readonly kind = "file";
  readonly createWritable = unused;
  readonly createSyncAccessHandle = unused;
  readonly move = unused;

  async getFile() {
    await this.reach("open");
    if (!this.disk.has(this.path)) throw new DOMException(this.path, "NotFoundError");
    const opened = this.look();
    if (!opened) throw new DOMException(this.path, "TypeMismatchError");
    // Chromium refuses to read a file that changed since `getFile`.
    return new DiskFile(opened, this.disk.timeOf(opened), async () => {
      await this.disk.operate({ kind: "read", path: this.path });
      const content = this.disk.at(this.path);
      if (!content) throw new DOMException(this.path, "NotFoundError");
      if (content !== opened || this.disk.locked.has(this.path))
        throw new DOMException(this.path, "NotReadableError");
      return content;
    });
  }
}

class DiskDirectoryHandle extends Entry implements FileSystemDirectoryHandle {
  readonly kind = "directory";
  readonly removeEntry = unused;

  getDirectoryHandle(name: string) {
    return this.#child(name, false, (path) => new DiskDirectoryHandle(this.disk, path));
  }

  getFileHandle(name: string) {
    return this.#child(name, true, (path) => new DiskFileHandle(this.disk, path));
  }

  resolve(other: FileSystemHandle) {
    return Promise.resolve(other instanceof Entry ? other.path.split("/") : null);
  }

  async *entries(): FileSystemDirectoryHandleAsyncIterator<
    [string, DiskDirectoryHandle | DiskFileHandle]
  > {
    await this.reach("list");
    if (!this.disk.has(this.path)) throw new DOMException(this.path, "NotFoundError");
    if (this.disk.locked.has(this.path)) {
      throw new DOMException(this.path, "NoModificationAllowedError");
    }
    for (const path of this.disk.listingOf(this.path)) {
      const kind = this.disk.at(path) ? DiskFileHandle : DiskDirectoryHandle;
      const handle = new kind(this.disk, path);
      yield [handle.name, handle];
    }
  }

  async *keys(): FileSystemDirectoryHandleAsyncIterator<string> {
    for await (const [name] of this.entries()) yield name;
  }

  async *values(): FileSystemDirectoryHandleAsyncIterator<DiskDirectoryHandle | DiskFileHandle> {
    for await (const [, handle] of this.entries()) yield handle;
  }

  [Symbol.asyncIterator]() {
    return this.entries();
  }

  async #child<A>(name: string, file: boolean, open: (path: string) => A) {
    const path = this.path === "" ? name : `${this.path}/${name}`;
    await this.reach("find", path);
    // Chromium does not tell a locked directory from one without this child.
    if (!this.disk.has(path) || this.disk.locked.has(this.path)) {
      throw new DOMException(path, "NotFoundError");
    }
    if ((this.look(path) !== undefined) !== file) {
      throw new DOMException(path, "TypeMismatchError");
    }
    return open(path);
  }
}

/** The folder that the user granted, and the open file in it. */
export function handlesOn(disk: Disk, file: string) {
  return [new DiskDirectoryHandle(disk, ""), new DiskFileHandle(disk, file)] as const;
}

/** What the caller gets: the answer, or the reason for none. */
export async function answerTo<A, R extends string>(
  question: Effect.Effect<A, { readonly reason: R }>,
) {
  const result = await Effect.runPromise(Effect.result(question));
  return Result.isSuccess(result) ? result.success : result.failure.reason;
}

interface Part<Commit> {
  readonly start: string;
  readonly key: string;
  readonly commits: readonly Commit[];
  readonly ended: boolean;
}

/** All parts of a history. */
export const wholeHistory = Effect.fnUntraced(function* <Commit, E>(
  repository: {
    history: (
      version: { ref: string } | { commit: string },
      after: { key: string; skip: number } | undefined,
    ) => Effect.Effect<Part<Commit>, E>;
  },
  version = { ref: "HEAD" },
) {
  let part = yield* repository.history(version, undefined);
  const commits = [...part.commits];
  while (!part.ended) {
    const after = { key: part.key, skip: commits.length };
    part = yield* repository.history({ commit: part.start }, after);
    commits.push(...part.commits);
  }
  return commits;
});
