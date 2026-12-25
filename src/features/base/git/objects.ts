import { Buffer } from "buffer";
import { Effect, Result, Schema } from "effect";
import { expandOid, readObject } from "isomorphic-git";
import { NoBase, type Reason } from "../errors.ts";
import { isObjectId, ObjectId } from "../protocol.ts";
import { GITDIR, noBaseOf, placesOf, sha1, View } from "./files.ts";

const ATTEMPTS = 6;
const FINAL = new Set<Reason>([
  "too-large",
  "unsupported-format",
  "changed",
  "unreadable",
  "permission-denied",
]);

// isomorphic-git expects the global of Node: https://isomorphic-git.org/docs/en/guide-browserify
Object.assign(globalThis, { Buffer });

export interface GitObject {
  readonly type: string;
  readonly content: Uint8Array<ArrayBuffer>;
}

const RawObject = Schema.Struct({
  type: Schema.String,
  object: Schema.instanceOf(Uint8Array<ArrayBuffer>),
});
const Ambiguous = Schema.Struct({
  name: Schema.Literal("AmbiguousError"),
  data: Schema.Struct({ matches: Schema.Array(Schema.String) }),
});

function objectFailure(cause: unknown) {
  return noBaseOf(cause, { NotFoundError: "missing-object" }, "damaged");
}

async function readVerified({ fs, cache }: View, id: ObjectId): Promise<GitObject> {
  const read = await readObject({ fs, cache, gitdir: GITDIR, oid: id, format: "content" });
  const { type, object } = Schema.decodeUnknownSync(RawObject)(read);
  const header = new TextEncoder().encode(`${type} ${object.length}\0`);
  const whole = new Uint8Array(header.length + object.length);
  whole.set(header);
  whole.set(object, header.length);
  // The library does not check a packed object against its hash.
  if ((await sha1(whole)) !== id) return Promise.reject(new NoBase({ reason: "damaged" }));
  return { type, content: whole.subarray(header.length) };
}

async function expand(view: View, prefix: string): Promise<readonly ObjectId[]> {
  const { fs, cache } = view;
  const found = await expandOid({ fs, cache, gitdir: GITDIR, oid: prefix }).catch(
    (cause: unknown) => (Schema.is(Ambiguous)(cause) ? cause.data.matches : Promise.reject(cause)),
  );
  // Git leaves temporary files next to the objects.
  return [found].flat().filter(isObjectId);
}

export class Objects {
  readonly #git: FileSystemDirectoryHandle;
  #view: View;

  constructor(git: FileSystemDirectoryHandle) {
    this.#git = git;
    this.#view = new View(git);
  }

  read(id: ObjectId) {
    return this.#settled(id, (view) => readVerified(view, id));
  }

  /** The objects whose hash starts with `prefix`. */
  expand(prefix: string) {
    return this.#settled(prefix, (view) => expand(view, prefix));
  }

  /**
   * `git gc` can move an object to another file during a read. A failure is real only if its view
   * began after a look at the places of the object, and the next look sees the same.
   */
  #settled<A>(id: string, run: (view: View) => Promise<A>): Effect.Effect<A, NoBase> {
    return Effect.gen({ self: this }, function* () {
      let view = this.#view;
      let before: string | undefined;
      for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
        const tried = view;
        const result = yield* Effect.result(
          Effect.tryPromise({ try: () => run(tried), catch: objectFailure }),
        );
        if (Result.isSuccess(result)) return result.success;
        if (FINAL.has(result.failure.reason)) return yield* result.failure;
        const after = yield* Effect.tryPromise({
          try: () => placesOf(this.#git, id),
          catch: objectFailure,
        });
        if (after !== undefined && after === before) return yield* result.failure;
        before = after;
        view = new View(this.#git);
        this.#view = view;
      }
      return yield* new NoBase({ reason: "changed" });
    });
  }
}
