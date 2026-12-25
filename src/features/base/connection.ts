import { Effect, Schema } from "effect";
import { NoBase, type Reason } from "./errors.ts";
import { Reply, type Request } from "./protocol.ts";

type Answer = typeof Reply.Type.result;

/** Asks a Worker about one file. The Worker starts with the first question. */
export class Connection {
  readonly #folder: FileSystemDirectoryHandle;
  readonly #file: FileSystemFileHandle;
  readonly #waiting = new Map<number, (answer: Answer) => void>();
  #worker: Worker | undefined;
  #lastId = 0;

  constructor(folder: FileSystemDirectoryHandle, file: FileSystemFileHandle) {
    this.#folder = folder;
    this.#file = file;
  }

  ask<A, I>(request: Request, answer: Schema.Codec<A, I>): Effect.Effect<A, NoBase> {
    return Effect.callback<Answer>((resume) => {
      const id = (this.#lastId += 1);
      this.#waiting.set(id, (given) => resume(Effect.succeed(given)));
      this.#started.postMessage({ id, request });
      return Effect.sync(() => this.#waiting.delete(id));
    }).pipe(
      Effect.flatMap((given) =>
        "reason" in given
          ? Effect.flatMap(this.#exact(given.reason), (reason) =>
              Effect.fail(new NoBase({ reason })),
            )
          : Effect.orDie(Schema.decodeUnknownEffect(answer)(given.value)),
      ),
    );
  }

  /** Ends the Worker and all questions. A later question starts a new one. */
  close() {
    this.#worker?.terminate();
    this.#worker = undefined;
    const waiting = [...this.#waiting.values()];
    this.#waiting.clear();
    for (const answer of waiting) answer({ reason: "failed" });
  }

  get #started() {
    if (this.#worker) return this.#worker;
    const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    worker.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
      const { id, result } = Schema.decodeUnknownSync(Reply)(data);
      this.#waiting.get(id)?.(result);
      this.#waiting.delete(id);
    });
    worker.addEventListener("error", () => {
      if (this.#worker === worker) this.close();
    });
    worker.postMessage({ folder: this.#folder, file: this.#file });
    this.#worker = worker;
    return worker;
  }

  /** The Worker only sees that the browser refuses. The page can ask whether a click helps. */
  #exact(reason: Reason): Effect.Effect<Reason> {
    if (reason !== "permission-denied") return Effect.succeed(reason);
    return Effect.map(permissionOf(this.#folder), (state) =>
      state === "denied" ? "permission-denied" : "permission-prompt",
    );
  }
}

export function permissionOf(folder: FileSystemDirectoryHandle): Effect.Effect<PermissionState> {
  return Effect.promise(
    async () => (await folder.queryPermission?.({ mode: "read" })) ?? "granted",
  );
}
