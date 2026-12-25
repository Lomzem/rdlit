import { Effect, Schema } from "effect";

const NAME = "rdlit-base";
const STORE = "folders";
const MAX_FOLDERS = 16;
const TIME_LIMIT = "2 seconds";

const Rows = Schema.Array(Schema.instanceOf(FileSystemDirectoryHandle));

/** Where the granted folders stay between visits. Without storage, nothing is remembered. */
export interface Folders {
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

function replaceAll(rows: readonly FileSystemDirectoryHandle[]) {
  return transact(async (store) => {
    store.clear();
    await Promise.all(rows.map((row) => answer(store.add(row))));
  });
}

const all = Effect.tryPromise(async () => {
  const rows = await transact((store) => answer(store.getAll()));
  return Schema.decodeUnknownSync(Rows)(rows).toReversed();
}).pipe(
  Effect.timeout(TIME_LIMIT),
  Effect.orElseSucceed((): readonly FileSystemDirectoryHandle[] => []),
);

const keep = Effect.fnUntraced(function* (folder: FileSystemDirectoryHandle) {
  const known = yield* all;
  yield* Effect.tryPromise(async () => {
    const others = await Promise.all(
      known.map(async (other) => ((await other.isSameEntry(folder)) ? [] : [other])),
    );
    await replaceAll([folder, ...others.flat()].slice(0, MAX_FOLDERS).toReversed());
  }).pipe(Effect.timeout(TIME_LIMIT), Effect.ignore);
});

export const folders: Folders = { all, keep };
