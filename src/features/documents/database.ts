import { Effect, Semaphore } from "effect";
import { StorageError, type StorageReason } from "./errors.ts";

const NAME = "rdlit";
const VERSION = 1;
const OPEN_LIMIT = "2 seconds";

export type StoreName = "documents" | "files" | "snapshots" | "steps" | "pages" | "journal";

function upgrade(database: IDBDatabase) {
  database.createObjectStore("documents", { keyPath: "id" });
  database.createObjectStore("files", { keyPath: ["document", "file"] });
  database.createObjectStore("snapshots", { keyPath: "document" });
  database.createObjectStore("steps", { keyPath: ["document", "block"] });
  database.createObjectStore("pages", { keyPath: ["document", "page"] });
  database.createObjectStore("journal", { keyPath: ["document", "seq"] });
}

function reasonOf(cause: unknown): StorageReason {
  const name = cause instanceof Error || cause instanceof DOMException ? cause.name : "";
  if (name === "QuotaExceededError") return "quota";
  return name === "VersionError" ? "blocked" : "gone";
}

function storageError(cause: unknown) {
  return new StorageError({ reason: reasonOf(cause) });
}

const request = Effect.callback<IDBDatabase, StorageError>((resume) => {
  let abandoned = false;
  const opening = indexedDB.open(NAME, VERSION);
  opening.addEventListener("upgradeneeded", () => upgrade(opening.result));
  opening.addEventListener("success", () => {
    if (abandoned) opening.result.close();
    else resume(Effect.succeed(opening.result));
  });
  opening.addEventListener("error", () => resume(Effect.fail(storageError(opening.error))));
  return Effect.sync(() => {
    abandoned = true;
  });
});

/**
 * An open request behind another tab's upgrade or deletion gets no event at all, so only a time
 * limit can report it.
 */
const connect = Effect.suspend(() => request).pipe(
  Effect.catchDefect((defect) => Effect.fail(storageError(defect))),
  Effect.timeoutOrElse({
    duration: OPEN_LIMIT,
    orElse: () => Effect.fail(new StorageError({ reason: "blocked" })),
  }),
);

export function answer(asked: IDBRequest): Promise<unknown> {
  return new Promise((resolve, reject) => {
    asked.addEventListener("success", () => resolve(asked.result));
    asked.addEventListener("error", () => reject(asked.error ?? new Error("Request failed")));
  });
}

function completion(transaction: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    transaction.addEventListener("complete", () => resolve());
    transaction.addEventListener("abort", () =>
      reject(transaction.error ?? new Error("Transaction aborted")),
    );
  });
}

/** Succeeds only after the whole transaction is on disk. `body` may await only its requests. */
export function transact<A>(
  database: IDBDatabase,
  stores: StoreName[],
  mode: "readonly" | "readwrite",
  body: (transaction: IDBTransaction) => Promise<A>,
): Effect.Effect<A, StorageError> {
  return Effect.tryPromise({
    try: async () => {
      const transaction = database.transaction(stores, mode, { durability: "strict" });
      const done = completion(transaction);
      const [value] = await Promise.all([
        body(transaction).then(
          (result) => {
            transaction.commit();
            return result;
          },
          (cause: unknown) => {
            if (transaction.error === null) transaction.abort();
            return Promise.reject(cause);
          },
        ),
        done,
      ]);
      return value;
    },
    catch: storageError,
  });
}

/** Opens the database when it is needed, and again after a failure. */
export class Connection {
  #database: IDBDatabase | undefined;
  readonly #onLost: () => void;

  constructor(onLost: () => void) {
    this.#onLost = onLost;
  }

  use<A>(run: (database: IDBDatabase) => Effect.Effect<A, StorageError>) {
    return Effect.flatMap(this.#opened, run).pipe(
      Effect.tapError(() => Effect.sync(() => this.close())),
    );
  }

  close() {
    this.#database?.close();
    this.#database = undefined;
  }

  readonly #opened = Semaphore.makeUnsafe(1).withPermit(
    Effect.suspend(() => (this.#database ? Effect.succeed(this.#database) : this.#open)),
  );

  readonly #open = Effect.map(connect, (database) => {
    const lose = () => {
      database.close();
      if (this.#database !== database) return;
      this.#database = undefined;
      this.#onLost();
    };
    database.addEventListener("close", lose);
    // A tab with a newer version of the app cannot upgrade while this connection is open.
    database.addEventListener("versionchange", lose);
    this.#database = database;
    return database;
  });
}
