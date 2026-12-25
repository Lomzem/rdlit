import { Buffer } from "buffer";
import { Effect, Result, Schema } from "effect";
import { expandOid, readObject } from "isomorphic-git";
import { NoBase, type Reason } from "../errors.ts";
import { ObjectId } from "../protocol.ts";
import { GITDIR, nameOf, sha1, View } from "./files.ts";

const ATTEMPTS = 6;
const FINAL = new Set<Reason>(["too-large", "unsupported-format"]);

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
const Ambiguous = Schema.Struct({ data: Schema.Struct({ matches: Schema.Array(ObjectId) }) });

function noBaseOf(cause: unknown) {
  if (cause instanceof NoBase) return cause;
  const name = nameOf(cause);
  if (name === "NotAllowedError") return new NoBase({ reason: "permission-denied" });
  return new NoBase({ reason: name === "NotFoundError" ? "missing-object" : "damaged" });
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

async function expand({ fs, cache }: View, prefix: string): Promise<readonly ObjectId[]> {
  const found = await expandOid({ fs, cache, gitdir: GITDIR, oid: prefix }).catch(
    (cause: unknown) => {
      if (nameOf(cause) !== "AmbiguousError") return Promise.reject(cause);
      return Schema.decodeUnknownSync(Ambiguous)(cause).data.matches;
    },
  );
  return typeof found === "string" ? [ObjectId.make(found)] : found;
}

export class Objects {
  readonly #git: FileSystemDirectoryHandle;
  #view: View;

  constructor(git: FileSystemDirectoryHandle) {
    this.#git = git;
    this.#view = new View(git);
  }

  read(id: ObjectId) {
    return this.#settled((view) => readVerified(view, id));
  }

  /** The objects whose hash starts with `prefix`. */
  expand(prefix: string) {
    return this.#settled((view) => expand(view, prefix));
  }

  /**
   * `git gc` can move an object to another file during a read. A failure is real only if it comes
   * from a view made after the first failure, and if the packs then stay the same.
   */
  #settled<A>(run: (view: View) => Promise<A>): Effect.Effect<A, NoBase> {
    return Effect.gen({ self: this }, function* () {
      let view = this.#view;
      for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
        const failed = view;
        const result = yield* Effect.result(
          Effect.tryPromise({ try: () => run(failed), catch: noBaseOf }),
        );
        if (Result.isSuccess(result)) return result.success;
        if (FINAL.has(result.failure.reason)) return yield* result.failure;
        view = this.#renewed(failed);
        if (attempt > 0 && (yield* samePacks(failed, view))) return yield* result.failure;
      }
      return yield* new NoBase({ reason: "changed" });
    });
  }

  /** Requests that fail together share one new view. */
  #renewed(failed: View) {
    if (this.#view === failed) this.#view = new View(this.#git);
    return this.#view;
  }
}

function samePacks(before: View, after: View) {
  return Effect.promise(async () => (await before.packs()) === (await after.packs()));
}
