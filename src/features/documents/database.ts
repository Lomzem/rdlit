import { Effect, Semaphore } from "effect";
import { nameOf, StorageError, type StorageReason } from "./errors.ts";

const NAME = "rdlit";
const VERSION = 1;
const OPEN_LIMIT = "2 seconds";

export type StoreName = "documents" | "snapshots" | "steps" | "pages" | "journal";

function upgrade(database: IDBDatabase) {
  database.createObjectStore("documents", { keyPath: "id" });
  database.createObjectStore("snapshots", { keyPath: "document" });
  database.createObjectStore("steps", { keyPath: ["document", "block"] });
  database.createObjectStore("pages", { keyPath: ["document", "page"] });
  database.createObjectStore("journal", { keyPath: ["document", "seq"] });
}

function reasonOf(cause: unknown): StorageReason {
  const name = nameOf(cause);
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

/**
 * Opens the database when it is needed. Only an open connection hears that the storage goes away,
 * so each one that ends counts as lost.
 */
export class Connection {
  #database: IDBDatabase | undefined;
  #losses = 0;
  onLost: () => void = () => undefined;

  /** What storage acknowledged before the last loss may be gone. */
  get losses() {
    return this.#losses;
  }

  use<A>(run: (database: IDBDatabase) => Effect.Effect<A, StorageError>) {
    return Effect.flatMap(this.#opened, run).pipe(
      Effect.tapError(({ reason }) => Effect.sync(() => reason === "gone" && this.#lose())),
    );
  }

  close() {
    this.#database?.close();
    this.#database = undefined;
  }

  readonly #opened = Semaphore.makeUnsafe(1).withPermit(
    Effect.suspend(() => (this.#database ? Effect.succeed(this.#database) : this.#open)),
  );

  #lose() {
    if (!this.#database) return;
    this.close();
    this.#losses += 1;
    this.onLost();
  }

  readonly #open = Effect.map(connect, (database) => {
    const lose = () => {
      database.close();
      if (this.#database === database) this.#lose();
    };
    database.addEventListener("close", lose);
    // A tab with a newer version of the app cannot upgrade while this connection is open.
    database.addEventListener("versionchange", lose);
    this.#database = database;
    return database;
  });
}
