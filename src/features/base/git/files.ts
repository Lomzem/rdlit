import { NoBase, type Reason } from "../errors.ts";

export const GITDIR = "/git";

const MAX_PACK = 2 ** 30;
const ATTEMPTS = 6;
const CHECKSUM = 20;
const PACK_INDEX_V2 = "ff744f6300000002";

/** The codes that isomorphic-git expects: https://isomorphic-git.org/docs/en/fs */
const CODES: Readonly<Record<string, string>> = {
  NotFoundError: "ENOENT",
  TypeMismatchError: "ENOTDIR",
};
const REASONS: Readonly<Record<string, Reason>> = {
  NotAllowedError: "permission-denied",
  // Chromium gives these when the operating system refuses.
  NotReadableError: "unreadable",
  NoModificationAllowedError: "unreadable",
  ObjectTooLargeError: "too-large",
};

function nameOf(cause: unknown) {
  return cause instanceof Error || cause instanceof DOMException ? cause.name : "";
}

/** What a failed file operation or library call says about the repository. */
export function noBaseOf(cause: unknown, others: Readonly<Record<string, Reason>>, rest: Reason) {
  if (cause instanceof NoBase) return cause;
  const name = nameOf(cause);
  return new NoBase({ reason: REASONS[name] ?? others[name] ?? rest });
}

/** Nothing is there, or something of another kind, or no file can have this name. */
export function isMissing(cause: unknown) {
  return /^(?:NotFound|TypeMismatch|Type)Error$/u.test(nameOf(cause));
}

function orMissing(cause: unknown) {
  return isMissing(cause) ? undefined : Promise.reject(cause);
}

function withCode(cause: unknown): Promise<never> {
  const code = CODES[nameOf(cause)];
  return Promise.reject(code ? Object.assign(new Error(code), { code }) : cause);
}

function refuse(reason: Reason): Promise<never> {
  return Promise.reject(new NoBase({ reason }));
}

function readOnly() {
  return refuse("failed");
}

function stateOf({ size, lastModified }: File) {
  return `${size} ${lastModified}`;
}

/** Git replaces files while we read. The browser then refuses the old file, so it reads again. */
export async function contentOf(directory: FileSystemDirectoryHandle, name: string, limit: number) {
  const states = new Set<string>();
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const file = await (await directory.getFileHandle(name)).getFile();
    if (file.size > limit) return refuse("too-large");
    const content = await file.arrayBuffer().catch((cause: unknown) => {
      const replaced = isMissing(cause) || nameOf(cause) === "NotReadableError";
      return replaced ? undefined : Promise.reject(cause);
    });
    if (content) return content;
    states.add(stateOf(file));
  }
  return refuse(states.size === 1 ? "unreadable" : "changed");
}

async function sightOf(handle: FileSystemDirectoryHandle | FileSystemFileHandle) {
  if (handle.kind === "directory") return handle.name;
  const file = await handle.getFile().catch(orMissing);
  return file && `${handle.name} ${stateOf(file)}`;
}

/**
 * What is where the object with this hash can be, or undefined if it changed during the look. Two
 * equal looks mean that no repack came between them, also when a new pack has the name of an old
 * one.
 */
export async function placesOf(git: FileSystemDirectoryHandle, id: string) {
  const objects = await git.getDirectoryHandle("objects");
  const sights: string[] = [];
  for (const name of [id.slice(0, 2), "pack"]) {
    const directory = await objects.getDirectoryHandle(name).catch(orMissing);
    if (!directory) continue;
    // Git also deletes the directory of its last loose object.
    const handles = await Array.fromAsync(directory.values()).catch(orMissing);
    if (!handles) return undefined;
    const seen = await Promise.all(handles.map(sightOf));
    for (const sight of seen) {
      if (sight === undefined) return undefined;
      sights.push(`${name}/${sight}`);
    }
  }
  // Chromium lists the same directory in another order each time.
  return sights.toSorted((one, other) => (one < other ? -1 : 1)).join("\n");
}

export async function sha1(content: BufferSource) {
  return new Uint8Array(await crypto.subtle.digest("SHA-1", content)).toHex();
}

/** The library trusts an index, so a damaged one could hide or swap an object. */
async function checkIndex(index: ArrayBuffer) {
  const bytes = new Uint8Array(index);
  const checksum = bytes.subarray(-CHECKSUM).toHex();
  if ((await sha1(bytes.subarray(0, -CHECKSUM))) !== checksum) return refuse("damaged");
  if (bytes.subarray(0, 8).toHex() !== PACK_INDEX_V2) return refuse("unsupported-format");
  return index;
}

/** One use of the object files, with what isomorphic-git keeps of them in memory. */
export class View {
  readonly cache = {};
  readonly #directories = new Map<string, FileSystemDirectoryHandle>();
  readonly #names = new Map<string, ReadonlySet<string>>();

  constructor(git: FileSystemDirectoryHandle) {
    this.#directories.set("", git);
  }

  readonly fs = {
    promises: {
      writeFile: readOnly,
      unlink: readOnly,
      mkdir: readOnly,
      rmdir: readOnly,
      symlink: readOnly,
      readlink: readOnly,
      // The library calls this without a path to see whether it returns a promise.
      readFile: (path?: string) =>
        path === undefined ? Promise.resolve() : this.#read(path).catch(withCode),
      readdir: async (path: string) => [...(await this.#list(path).catch(withCode))],
      stat: (path: string) => this.#stat(path).catch(withCode),
      lstat: (path: string) => this.#stat(path).catch(withCode),
    },
  };

  async #directory(path: string): Promise<FileSystemDirectoryHandle> {
    const known = this.#directories.get(path);
    if (known) return known;
    const end = path.lastIndexOf("/");
    const parent = await this.#directory(path.slice(0, end));
    const directory = await parent.getDirectoryHandle(path.slice(end + 1));
    this.#directories.set(path, directory);
    return directory;
  }

  async #list(path: string): Promise<ReadonlySet<string>> {
    const directory = await this.#directory(path.slice(GITDIR.length));
    const names = new Set(await Array.fromAsync(directory.keys()));
    this.#names.set(path, names);
    return names;
  }

  /** Asks the last look only. The library asks this before each read of a pack in memory. */
  async #stat(path: string) {
    const end = path.lastIndexOf("/");
    const names = this.#names.get(path.slice(0, end)) ?? (await this.#list(path.slice(0, end)));
    if (names.has(path.slice(end + 1))) return {};
    return Promise.reject(new DOMException(path, "NotFoundError"));
  }

  async #read(path: string) {
    const end = path.lastIndexOf("/");
    const directory = await this.#directory(path.slice(GITDIR.length, end));
    // The library copies a Uint8Array, but not an ArrayBuffer.
    const content = await contentOf(directory, path.slice(end + 1), MAX_PACK);
    return path.endsWith(".idx") ? checkIndex(content) : content;
  }
}
