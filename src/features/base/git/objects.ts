import { Effect, Result } from "effect";
import { NoBase } from "../errors.ts";
import { isObjectId, type ObjectId } from "../protocol.ts";
import { MAX_BYTES } from "../text.ts";
import {
  checkAccess,
  contentOf,
  isMissing,
  lookUp,
  noBaseOf,
  orMissing,
  refuse,
  sha1,
  stateOf,
} from "./files.ts";
import { inflateLoose, type GitObject } from "./inflate.ts";
import type { Pack, Packs } from "./pack.ts";

const ATTEMPTS = 6;
/** Deflate makes content that it cannot shorten only a little longer. */
const MAX_LOOSE = MAX_BYTES + 2 ** 20;

/** Git knows this object without a file for it. */
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

function objectFailure(cause: unknown) {
  return noBaseOf(cause, { NotFoundError: "changed" }, "damaged");
}

/** The files with these names in one directory below `objects`. */
interface Seen {
  readonly files: ReadonlyMap<string, File>;
  /** Why the browser cannot look into the directory. */
  readonly locked?: NoBase;
}

async function filesIn(
  objects: FileSystemDirectoryHandle,
  name: string,
  isWanted: (file: string) => boolean,
) {
  const directory = await objects.getDirectoryHandle(name).catch(orMissing);
  if (!directory) {
    await checkAccess(objects);
    return new Map<string, File>();
  }
  const handles = await Array.fromAsync(directory.values());
  const files = handles.flatMap((handle) =>
    handle.kind === "file" && isWanted(handle.name) ? [handle] : [],
  );
  return new Map(
    await Promise.all(
      files.map(async (file) => [file.name, await lookUp(() => file.getFile())] as const),
    ),
  );
}

/** Undefined if git deleted something during the look. */
async function lookInto(
  objects: FileSystemDirectoryHandle,
  name: string,
  isWanted: (file: string) => boolean,
): Promise<Seen | undefined> {
  return filesIn(objects, name, isWanted).then(
    (files) => ({ files }),
    (cause: unknown) => {
      if (isMissing(cause)) return undefined;
      const locked = objectFailure(cause);
      return locked.reason === "unreadable" ? { files: new Map(), locked } : Promise.reject(locked);
    },
  );
}

/** The files that can hold an object, as they are at one moment. */
interface Look {
  readonly loose: Seen;
  readonly packs: Seen;
  /**
   * Two equal states mean that no repack came between them, also when a new pack has the name of
   * an old one.
   */
  readonly state: string;
}

async function lookFor(git: FileSystemDirectoryHandle, prefix: string): Promise<Look | undefined> {
  const objects = await git.getDirectoryHandle("objects").catch(orMissing);
  if (!objects) return undefined;
  const rest = prefix.slice(2);
  // Git writes the pack before it deletes the loose object, so this order never loses one.
  const loose = await lookInto(objects, prefix.slice(0, 2), (name) => name.startsWith(rest));
  const packs = await lookInto(objects, "pack", (name) => /\.(?:idx|pack)$/u.test(name));
  if (!loose || !packs) return undefined;
  const states = [loose, packs].map(({ files, locked }) => [
    locked !== undefined,
    // Chromium lists the same directory in another order each time.
    [...files].map(([name, file]) => `${name} ${stateOf(file)}`).toSorted(),
  ]);
  return { loose, packs, state: JSON.stringify(states) };
}

/** Git finds each damage by the hash, and so does this. */
async function verified(id: ObjectId, { type, content }: GitObject): Promise<GitObject> {
  const header = new TextEncoder().encode(`${type} ${content.length}\0`);
  const whole = new Uint8Array(header.length + content.length);
  whole.set(header);
  whole.set(content, header.length);
  return (await sha1(whole)) === id ? { type, content } : refuse("damaged");
}

async function looseIn(file: File, id: ObjectId) {
  const object = inflateLoose(await contentOf(file, MAX_LOOSE));
  return typeof object === "string" ? refuse(object) : verified(id, object);
}

/** Also if another pack fails. Then nothing tells whether that one has the object. */
async function packedIn(packs: Iterable<Pack>, id: ObjectId) {
  let failure: unknown;
  for (const pack of packs) {
    const object = await pack
      .read(id)
      .then((found) => found && verified(id, found))
      .catch((cause: unknown) => {
        failure ??= cause;
        return undefined;
      });
    if (object) return { object };
  }
  return { failure };
}

export class Objects {
  readonly #git: FileSystemDirectoryHandle;
  readonly #packs: Packs;

  constructor(git: FileSystemDirectoryHandle, packs: Packs) {
    this.#git = git;
    this.#packs = packs;
  }

  /** Most objects are in a pack that is in memory, or are loose, and need no look. */
  read(id: ObjectId): Effect.Effect<GitObject, NoBase> {
    if (id === EMPTY_TREE) return Effect.succeed({ type: "tree", content: new Uint8Array() });
    return Effect.tryPromise({
      try: async () => (await packedIn(this.#packs.known, id)).object ?? (await this.#loose(id)),
      catch: objectFailure,
    }).pipe(
      Effect.catch(() =>
        this.#settled(id, async ({ loose, packs }) => {
          const known = await this.#packs.update(packs.files);
          const { object, failure } = await packedIn(known, id);
          if (object) return object;
          const file = loose.files.get(id.slice(2));
          if (file) return looseIn(file, id);
          return Promise.reject(
            failure ?? loose.locked ?? packs.locked ?? new NoBase({ reason: "missing-object" }),
          );
        }),
      ),
    );
  }

  /** The objects whose hash starts with `prefix`. */
  expand(prefix: string): Effect.Effect<readonly ObjectId[], NoBase> {
    return this.#settled(prefix, async ({ loose, packs }) => {
      const locked = loose.locked ?? packs.locked;
      if (locked) return Promise.reject(locked);
      const known = await this.#packs.update(packs.files);
      const packed = await Promise.all(known.map((pack) => pack.startingWith(prefix)));
      // Git leaves temporary files next to the objects.
      const names = [...loose.files.keys()].map((name) => prefix.slice(0, 2) + name);
      const found = new Set([...names.filter((name) => isObjectId(name)), ...packed.flat()]);
      return found.size > 0 ? [...found] : refuse("missing-object");
    }).pipe(
      Effect.catchIf(
        ({ reason }) => reason === "missing-object",
        () => Effect.succeed([]),
      ),
    );
  }

  async #loose(id: ObjectId) {
    const objects = await this.#git.getDirectoryHandle("objects");
    const directory = await objects.getDirectoryHandle(id.slice(0, 2));
    return looseIn(await (await directory.getFileHandle(id.slice(2))).getFile(), id);
  }

  /**
   * `git gc` can move an object to another file during a read. A failure is real only if the next
   * look sees the same files as the one before the try.
   */
  #settled<A>(prefix: string, run: (look: Look) => Promise<A>): Effect.Effect<A, NoBase> {
    return Effect.gen({ self: this }, function* () {
      let before: string | undefined;
      let failure = new NoBase({ reason: "changed" });
      for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
        const look = yield* Effect.tryPromise({
          try: () => lookFor(this.#git, prefix),
          catch: objectFailure,
        });
        if (look && look.state === before) return yield* failure;
        before = look?.state;
        if (!look) continue;
        const result = yield* Effect.result(
          Effect.tryPromise({ try: () => run(look), catch: objectFailure }),
        );
        if (Result.isSuccess(result)) return result.success;
        failure = result.failure;
      }
      return yield* new NoBase({ reason: "changed" });
    });
  }
}
