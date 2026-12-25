import { Effect } from "effect";
import { NoBase } from "../errors.ts";
import { isObjectId, ObjectId } from "../protocol.ts";
import { checkAccess, contentAt, isMissing, lookUp, noBaseOf, orMissing } from "./files.ts";

const MAX_DEPTH = 5;
/** Real settings and attributes are far smaller, and their parsers are slow for more. */
const MAX_TEXT = 2 ** 20;
/** These have a line for each ref or commit. */
const MAX_LIST = 128 * 2 ** 20;
const HEADER = "# pack-refs with: ";
const PACKED = /^([0-9a-f]{40}) (.+)$/iu;
const PEELED = /^\^[0-9a-f]{40}$/iu;
const MAX_LOOSE = 4096;
const LOOSE = /^(?:ref:[ \t\r\n]*(.*[^ \t\r\n])|([0-9a-fA-F]{40})(?:[ \t\r\n].*)?)[ \t\r\n]*$/su;
/** https://git-scm.com/docs/git-check-ref-format */
const REF_NAME =
  /^refs\/(?!.*(?:\.\.|@\{|\/\/|\/\.|\.lock(?:\/|$)))(?![.\/])[^[\p{Cc}&&\p{ASCII}] ~^:?*\[\\]+(?<![.\/])$/sv;

/** The decoder writes this for a name that is not UTF-8. Two such names can then look the same. */
const NOT_UTF_8 = "\uFFFD";

/** Git refuses a damaged file too, although another place can still hold an older value. */
function accepted<A>(parsed: A | undefined) {
  return parsed === undefined
    ? Effect.fail(new NoBase({ reason: "damaged" }))
    : Effect.succeed(parsed);
}

function refFailure(cause: unknown) {
  return noBaseOf(cause, {}, "failed");
}

async function textAt(directory: FileSystemDirectoryHandle, path: string, limit: number) {
  const names = path.split("/");
  let parent = directory;
  const read = async () => {
    for (const name of names.slice(0, -1)) {
      const outer = parent;
      parent = await lookUp(() => outer.getDirectoryHandle(name));
    }
    return contentAt(parent, names.at(-1) ?? "", limit);
  };
  const content = await read().catch(async (cause: unknown) => {
    if (!isMissing(cause)) return Promise.reject(cause);
    await checkAccess(parent).catch(orMissing);
    return undefined;
  });
  return content && new TextDecoder("utf-8", { ignoreBOM: true }).decode(content);
}

/** The text of a file, or undefined if there is none. */
export function readFile(directory: FileSystemDirectoryHandle, path: string, limit = MAX_TEXT) {
  return Effect.tryPromise({ try: () => textAt(directory, path, limit), catch: refFailure });
}

/** The commits whose parents are not in a shallow clone, as text. */
export const readShallow = Effect.fnUntraced(function* (git: FileSystemDirectoryHandle) {
  const text = (yield* readFile(git, "shallow", MAX_LIST)) ?? "";
  if (text === "") return [];
  // Git reads the hash of each line and ignores the rest.
  const ids = text
    .replace(/\n$/u, "")
    .split("\n")
    .map((line) => line.slice(0, 40).toLowerCase());
  return yield* accepted(ids.every((id) => isObjectId(id)) ? ids : undefined);
});

async function looseNames(parent: FileSystemDirectoryHandle, path: string): Promise<string[]> {
  const [name = "", ...rest] = path.split("/");
  const directory = await lookUp(() => parent.getDirectoryHandle(name));
  if (rest.length > 0) return looseNames(directory, rest.join("/"));
  const names = await Array.fromAsync(directory.entries(), async ([child, { kind }]) => {
    if (kind === "file") return [child];
    return (await looseOrNone(directory, child)).map((inner) => `${child}/${inner}`);
  });
  return names.flat();
}

/** Git deletes a directory that has no more loose refs. */
function looseOrNone(parent: FileSystemDirectoryHandle, path: string) {
  return looseNames(parent, path)
    .catch(orMissing)
    .then((names = []) => names);
}

/** The objects by ref, or undefined for a file that git refuses. */
function parsePackedRefs(text: string): ReadonlyMap<string, ObjectId> | undefined {
  const refs = new Map<string, ObjectId>();
  const lines = text.split("\n");
  // Each line has an end, so a cut line is the last one here.
  if (lines.pop() !== "") return undefined;
  let peelable = false;
  for (const [index, line] of lines.entries()) {
    if (index === 0 && line.startsWith(HEADER)) continue;
    if (peelable && PEELED.test(line)) {
      peelable = false;
      continue;
    }
    const [, id = "", name = ""] = PACKED.exec(line) ?? [];
    const known = !name.includes(NOT_UTF_8);
    if (!REF_NAME.test(name) || refs.has(name)) return undefined;
    if (known) refs.set(name, ObjectId.make(id.toLowerCase()));
    peelable = true;
  }
  return refs;
}

/** The object or the other ref that a loose ref names, or undefined for text that git refuses. */
function parseLooseRef(text: string) {
  const [, target, id] = (text.length <= MAX_LOOSE && LOOSE.exec(text)) || [];
  if (id !== undefined) return { id: ObjectId.make(id.toLowerCase()) };
  return target !== undefined && REF_NAME.test(target) ? { target } : undefined;
}

/** What a loose ref names. */
const targetOf = Effect.fnUntraced(function* (text: string) {
  const { id, target } = yield* accepted(parseLooseRef(text));
  if (target?.includes(NOT_UTF_8)) return yield* new NoBase({ reason: "unsupported-format" });
  return { id, target };
});

export class Refs {
  readonly #git: FileSystemDirectoryHandle;

  constructor(git: FileSystemDirectoryHandle) {
    this.#git = git;
  }

  /** The full names of the refs below `prefix`, for example `refs/heads`. */
  readonly list = Effect.fnUntraced({ self: this }, function* (this: Refs, prefix: string) {
    // Git packs a ref before it deletes the loose file, so this order never loses one.
    const loose = yield* Effect.tryPromise({
      try: () => looseOrNone(this.#git, prefix),
      catch: refFailure,
    });
    const names = loose
      .map((name) => `${prefix}/${name}`)
      .filter((name) => REF_NAME.test(name) && !name.includes(NOT_UTF_8));
    const packed = [...(yield* this.#packed).keys()].filter((name) =>
      name.startsWith(`${prefix}/`),
    );
    return [...new Set([...names, ...packed])].toSorted();
  });

  /** The object of `HEAD` or of a full name, or undefined for a ref without one. */
  readonly resolve = Effect.fnUntraced({ self: this }, function* (this: Refs, name: string) {
    if (name !== "HEAD" && !REF_NAME.test(name)) return undefined;
    let ref = name;
    for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
      const loose = yield* readFile(this.#git, ref);
      if (loose === undefined) return (yield* this.#packed).get(ref);
      const { id, target } = yield* targetOf(loose);
      if (target === undefined) return id;
      ref = target;
    }
    return yield* new NoBase({ reason: "damaged" });
  });

  /** The branch of `HEAD`, or undefined when `HEAD` is detached. */
  get branch() {
    return Effect.gen({ self: this }, function* () {
      const { target } = yield* targetOf((yield* readFile(this.#git, "HEAD")) ?? "");
      return target?.startsWith("refs/heads/") ? target : undefined;
    });
  }

  get #packed() {
    return Effect.flatMap(readFile(this.#git, "packed-refs", MAX_LIST), (text = "") =>
      accepted(parsePackedRefs(text)),
    );
  }
}
