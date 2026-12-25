import { Effect } from "effect";
import { NoBase } from "../errors.ts";
import { nameOf } from "./files.ts";
import { ObjectId } from "../protocol.ts";

const MAX_DEPTH = 5;
const ATTEMPTS = 6;
const HASH = /^[0-9a-f]{40}$/u;
const PACKED = /^([0-9a-f]{40}) (\S.*)$/gmu;

function noBaseOf(cause: unknown) {
  if (nameOf(cause) === "NotAllowedError") return new NoBase({ reason: "permission-denied" });
  return new NoBase({ reason: "failed" });
}

function isMissing(cause: unknown) {
  return /^(?:NotFound|TypeMismatch|Type)Error$/u.test(nameOf(cause));
}

/** The text of a file, or undefined if there is none. Git replaces small files while we read. */
export function readFile(directory: FileSystemDirectoryHandle, path: string) {
  const read = async () => {
    const names = path.split("/");
    let parent = directory;
    for (const name of names.slice(0, -1)) parent = await parent.getDirectoryHandle(name);
    const file = await (await parent.getFileHandle(names.at(-1) ?? "")).getFile();
    return file.text().catch((cause: unknown) =>
      // The file was there a moment ago, so this is a replacement.
      Promise.reject(isMissing(cause) ? new DOMException(path, "NotReadableError") : cause),
    );
  };
  return Effect.tryPromise({
    try: () => read().catch((cause) => (isMissing(cause) ? undefined : Promise.reject(cause))),
    catch: (cause) => cause,
  }).pipe(
    Effect.retry({
      times: ATTEMPTS,
      while: (cause) => nameOf(cause) === "NotReadableError",
    }),
    Effect.mapError((cause) =>
      nameOf(cause) === "NotReadableError" ? new NoBase({ reason: "changed" }) : noBaseOf(cause),
    ),
  );
}

async function looseNames(git: FileSystemDirectoryHandle, prefix: string): Promise<string[]> {
  let directory = git;
  for (const name of prefix.split("/")) directory = await directory.getDirectoryHandle(name);
  const names = await Array.fromAsync(directory.entries(), ([name, handle]) => {
    if (handle.kind === "directory") return looseNames(git, `${prefix}/${name}`);
    return name.endsWith(".lock") ? [] : [`${prefix}/${name}`];
  });
  return names.flat();
}

export class Refs {
  readonly #git: FileSystemDirectoryHandle;

  constructor(git: FileSystemDirectoryHandle) {
    this.#git = git;
  }

  /** The full names of the refs below `prefix`, for example `refs/heads`. */
  readonly list = Effect.fnUntraced({ self: this }, function* (this: Refs, prefix: string) {
    // Git packs a ref before it deletes the loose file, so this order never loses one.
    const loose = yield* Effect.tryPromise({
      try: () =>
        looseNames(this.#git, prefix).catch((cause: unknown) =>
          isMissing(cause) ? [] : Promise.reject(cause),
        ),
      catch: noBaseOf,
    });
    const packed = [...(yield* this.#packed).keys()].filter((name) =>
      name.startsWith(`${prefix}/`),
    );
    return [...new Set([...loose, ...packed])].toSorted();
  });

  /** The object of a ref, or undefined for a ref without one. */
  readonly resolve = Effect.fnUntraced({ self: this }, function* (this: Refs, name: string) {
    let ref = name;
    for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
      const loose = yield* readFile(this.#git, ref);
      const text = loose === undefined ? (yield* this.#packed).get(ref) : loose.trimEnd();
      if (text === undefined) return undefined;
      if (HASH.test(text)) return ObjectId.make(text);
      const target = /^ref:\s*(refs\/.+)$/u.exec(text)?.[1];
      // Git refuses an empty or damaged ref. An older packed value would be a wrong version.
      if (target === undefined) return yield* new NoBase({ reason: "damaged" });
      ref = target;
    }
    return yield* new NoBase({ reason: "damaged" });
  });

  /** The branch of `HEAD`, or undefined when `HEAD` is detached. */
  get branch() {
    return Effect.map(
      readFile(this.#git, "HEAD"),
      (head) => /^ref:\s*(refs\/heads\/.+?)\s*$/u.exec(head ?? "")?.[1],
    );
  }

  get #packed() {
    return Effect.map(
      readFile(this.#git, "packed-refs"),
      (text = "") =>
        new Map(Array.from(text.matchAll(PACKED), ([, id = "", name = ""]) => [name, id])),
    );
  }
}
