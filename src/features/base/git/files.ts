import { NoBase, type Reason } from "../errors.ts";

export const GITDIR = "/git";

const PACKS = `${GITDIR}/objects/pack`;
const MAX_PACK = 2 ** 30;
const CHECKSUM = 20;
const PACK_INDEX_V2 = "ff744f6300000002";

/** The codes that isomorphic-git expects: https://isomorphic-git.org/docs/en/fs */
const CODES: Readonly<Record<string, string>> = {
  NotFoundError: "ENOENT",
  TypeMismatchError: "ENOTDIR",
};

export function nameOf(cause: unknown) {
  return cause instanceof Error || cause instanceof DOMException ? cause.name : "";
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

export async function sha1(content: BufferSource) {
  return new Uint8Array(await crypto.subtle.digest("SHA-1", content)).toHex();
}

/** The library trusts an index, so a damaged one could hide or swap an object. */
async function checkIndex(index: ArrayBuffer) {
  const bytes = new Uint8Array(index);
  if (bytes.subarray(0, 8).toHex() !== PACK_INDEX_V2) return refuse("unsupported-format");
  const checksum = bytes.subarray(-CHECKSUM).toHex();
  if ((await sha1(bytes.subarray(0, -CHECKSUM))) !== checksum) return refuse("damaged");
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

  /** The packs at the last look, or now if there was none. */
  async packs() {
    const names = this.#names.get(PACKS) ?? (await this.#list(PACKS).catch(() => new Set("")));
    return [...names].toSorted().join("\n");
  }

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
    const file = await (await directory.getFileHandle(path.slice(end + 1))).getFile();
    if (file.size > MAX_PACK) return refuse("too-large");
    // The library copies a Uint8Array, but not an ArrayBuffer.
    const content = await file.arrayBuffer();
    return path.endsWith(".idx") ? checkIndex(content) : content;
  }
}
