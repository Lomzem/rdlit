import { Effect, Schema } from "effect";

const NAME = "rdlit-base";
const STORE = "folders";
const MAX_FOLDERS = 16;
const TIME_LIMIT = "2 seconds";

/** The class exists only in a browser, and the build renders the page without one. */
const rowsIn = (value: unknown) =>
  Schema.decodeUnknownSync(Schema.Array(Schema.instanceOf(FileSystemDirectoryHandle)))(value);

/** Where the granted folders stay between visits. Without storage, nothing is remembered. */
interface Folders {
  /** The newest first. */
  readonly all: Effect.Effect<readonly FileSystemDirectoryHandle[]>;
  readonly keep: (folder: FileSystemDirectoryHandle) => Effect.Effect<void>;
}

function answer<A>(asked: IDBRequest<A>) {
  return new Promise<A>((resolve, reject) => {
    asked.addEventListener("success", () => resolve(asked.result));
    asked.addEventListener("error", () => reject(asked.error ?? new Error("Request failed")));
  });
}

async function transact<A>(run: (store: IDBObjectStore) => Promise<A>) {
  const opening = indexedDB.open(NAME, 1);
  opening.addEventListener("upgradeneeded", () =>
    opening.result.createObjectStore(STORE, { autoIncrement: true }),
  );
  const database = await answer(opening);
  const transaction = database.transaction(STORE, "readwrite");
  const ended = new Promise((resolve, reject) => {
    transaction.addEventListener("complete", resolve);
    transaction.addEventListener("abort", () => reject(transaction.error ?? new Error("Aborted")));
  });
  return Promise.all([run(transaction.objectStore(STORE)), ended])
    .then(([value]) => value)
    .finally(() => database.close());
}

/** The rows by key, the oldest first. */
const rows = Effect.tryPromise(async () => {
  const [keys, folders] = await transact((store) =>
    Promise.all([answer(store.getAllKeys()), answer(store.getAll())]),
  );
  return rowsIn(folders).flatMap((folder, index) => {
    const key = keys[index];
    return key === undefined ? [] : [{ key, folder }];
  });
}).pipe(Effect.timeout(TIME_LIMIT));

const all = rows.pipe(
  Effect.map((known) => known.map(({ folder }) => folder).toReversed()),
  Effect.orElseSucceed((): readonly FileSystemDirectoryHandle[] => []),
);

/** Adds one row and deletes only rows that it saw, because another tab can add one now. */
const keep = Effect.fnUntraced(
  function* (folder: FileSystemDirectoryHandle) {
    const known = yield* rows;
    yield* Effect.tryPromise(async () => {
      const same = await Promise.all(known.map((other) => other.folder.isSameEntry(folder)));
      const others = known.filter((_, index) => !same[index]);
      const old = [
        ...known.filter((_, index) => same[index]),
        ...others.slice(0, Math.max(0, others.length + 1 - MAX_FOLDERS)),
      ];
      await transact(async (store) => {
        store.add(folder);
        for (const { key } of old) store.delete(key);
      });
    }).pipe(Effect.timeout(TIME_LIMIT));
  },
  (kept) => Effect.ignore(kept),
);

export const folders: Folders = { all, keep };
