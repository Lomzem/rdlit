import { Predicate } from "effect";

/**
 * Holds the write transactions and file writes of one tab, so that a replay chooses when each one
 * ends. It changes only the browser's own objects, before the module uses them.
 */
interface HeldTransaction {
  readonly commit: () => Promise<"durable" | "aborted">;
  /** Ends the transaction as the browser does when the quota is used up. */
  readonly refuse: () => Promise<"durable" | "aborted">;
  readonly acknowledge: () => void;
}

function wrap<T, K extends keyof T>(target: T, name: K, around: (original: T[K]) => T[K]) {
  target[name] = around(target[name]);
}

let held: HeldTransaction | undefined;
const reads = { active: 0, ended: 0 };

function count(transaction: IDBTransaction) {
  reads.active += 1;
  const end = () => {
    reads.active -= 1;
    reads.ended += 1;
  };
  transaction.addEventListener("complete", end);
  transaction.addEventListener("abort", end);
}

function abortForQuota(transaction: IDBTransaction) {
  const error = new DOMException("Refused by the test", "QuotaExceededError");
  Object.defineProperty(transaction, "error", { value: error });
  transaction.abort();
}

function hold(transaction: IDBTransaction) {
  const commit = transaction.commit.bind(transaction);
  let free = false;
  let delivered = false;
  // This listener is the first one, so the module does not see the event yet.
  const ended = new Promise<"durable" | "aborted">((resolve) => {
    transaction.addEventListener("complete", (event) => {
      if (delivered) return;
      event.stopImmediatePropagation();
      resolve("durable");
    });
    transaction.addEventListener("abort", () => {
      held = undefined;
      resolve("aborted");
    });
  });
  const mine: HeldTransaction = {
    commit: () => {
      free = true;
      return ended;
    },
    refuse: () => {
      abortForQuota(transaction);
      return ended;
    },
    acknowledge: () => {
      held = undefined;
      delivered = true;
      transaction.dispatchEvent(new Event("complete"));
    },
  };
  transaction.commit = () => {
    held = mine;
    const [name = ""] = transaction.objectStoreNames;
    const store = transaction.objectStore(name);
    const keepOpen = () => {
      if (free) commit();
      else store.count().addEventListener("success", keepOpen);
    };
    keepOpen();
  };
}

export function holdTransactions() {
  wrap(
    IDBDatabase.prototype,
    "transaction",
    (begin) =>
      function (this: IDBDatabase, stores, mode, options) {
        const transaction = begin.call(this, stores, mode, options);
        if (mode === "readwrite") hold(transaction);
        else count(transaction);
        return transaction;
      },
  );
}

export async function nextTransaction() {
  for (;;) {
    if (held) return held;
    await new Promise((resolve) => setTimeout(resolve));
  }
}

let refusing = false;

/** Ends each write transaction as the browser does when the quota is used up. */
export function refuseTransactions(refuse: boolean) {
  if (!refusing && refuse) {
    wrap(
      IDBDatabase.prototype,
      "transaction",
      (begin) =>
        function (this: IDBDatabase, stores, mode, options) {
          const transaction = begin.call(this, stores, mode, options);
          const commit = transaction.commit.bind(transaction);
          transaction.commit = () => {
            if (refusing && mode === "readwrite") abortForQuota(transaction);
            else commit();
          };
          return transaction;
        },
    );
  }
  refusing = refuse;
}

/** Each write transaction takes at least this long, so that something else can happen meanwhile. */
export function slowTransactions(milliseconds: number) {
  wrap(
    IDBDatabase.prototype,
    "transaction",
    (begin) =>
      function (this: IDBDatabase, stores, mode, options) {
        const transaction = begin.call(this, stores, mode, options);
        if (mode !== "readwrite") return transaction;
        const commit = transaction.commit.bind(transaction);
        const [name = ""] = transaction.objectStoreNames;
        transaction.commit = () => {
          const start = performance.now();
          const keepOpen = () => {
            if (performance.now() - start >= milliseconds) commit();
            else transaction.objectStore(name).count().addEventListener("success", keepOpen);
          };
          keepOpen();
        };
        return transaction;
      },
  );
}

let away = false;

/** The storage answers nothing, neither to reads nor to writes. */
export function loseStorage(lose: boolean) {
  if (!away && lose) {
    wrap(
      IDBDatabase.prototype,
      "transaction",
      (begin) =>
        function (this: IDBDatabase, ...asked) {
          if (away) this.close();
          return begin.apply(this, asked);
        },
    );
  }
  away = lose;
}

/** Commits and acknowledges held transactions until the page goes away. */
export function commitAll() {
  setInterval(() => {
    const transaction = held;
    void transaction?.commit().then(transaction.acknowledge);
  }, 20);
}

export function recordDurability() {
  const seen = new Set<string>();
  wrap(
    IDBDatabase.prototype,
    "transaction",
    (begin) =>
      function (this: IDBDatabase, stores, mode, options) {
        const transaction = begin.call(this, stores, mode, options);
        if (mode === "readwrite") seen.add(transaction.durability);
        return transaction;
      },
  );
  return seen;
}

export function endedReads() {
  return reads.active === 0 ? reads.ended : 0;
}

export function heldTransaction() {
  return held;
}

const undelivered: (() => void)[] = [];

function isNews(event: Event) {
  if (!(event instanceof MessageEvent)) return false;
  const message: unknown = event.data;
  return Predicate.hasProperty(message, "type") && message.type === "stored";
}

/** Holds the news of a stored edit. Other messages arrive at once. */
export function holdNews() {
  wrap(
    BroadcastChannel.prototype,
    "addEventListener",
    (listen) =>
      function (
        this: BroadcastChannel,
        type: string,
        listener: EventListenerOrEventListenerObject,
      ) {
        listen.call(this, type, (event: Event) => {
          if (typeof listener !== "function") return;
          if (isNews(event)) undelivered.push(() => listener(event));
          else listener(event);
        });
      },
  );
}

export function heldNews() {
  return undelivered.length;
}

export function deliverNews() {
  const news = undelivered.splice(0);
  for (const deliver of news) deliver();
  return news.length > 0;
}

type FileStep = "opening" | "closed";
let fileStep:
  | { readonly at: FileStep; readonly go: () => void; readonly fail: () => void }
  | undefined;

function stopAt(at: FileStep) {
  return new Promise<void>((resolve, reject) => {
    fileStep = {
      at,
      go: () => {
        fileStep = undefined;
        resolve();
      },
      fail: () => {
        fileStep = undefined;
        reject(new DOMException("Refused by the test", "NotAllowedError"));
      },
    };
  });
}

export function holdFileWrites() {
  wrap(
    FileSystemFileHandle.prototype,
    "createWritable",
    (create) =>
      async function (this: FileSystemFileHandle, options) {
        await stopAt("opening");
        const stream = await create.call(this, options);
        const close = stream.close.bind(stream);
        stream.close = async () => {
          await close();
          await stopAt("closed");
        };
        return stream;
      },
  );
}

export function heldFileStep() {
  return fileStep;
}

/** Waits until a file write stops at this step. */
export async function fileStepAt(at: FileStep) {
  for (;;) {
    const step = heldFileStep();
    if (step?.at === at) return step;
    await new Promise((resolve) => setTimeout(resolve));
  }
}

/** The next file write fails before it starts. */
export function failFileWrite() {
  let failed = false;
  wrap(
    FileSystemFileHandle.prototype,
    "createWritable",
    (create) =>
      function (this: FileSystemFileHandle, options) {
        if (failed) return create.call(this, options);
        failed = true;
        return Promise.reject(new DOMException("Refused by the test", "NotAllowedError"));
      },
  );
}

/**
 * The user chooses this file in every save dialog from now on. The real dialog of Chromium also
 * empties the file, which `dialog.spec.ts` covers.
 */
export function chooseInDialog(handle: FileSystemFileHandle) {
  Object.assign(globalThis, { showSaveFilePicker: () => Promise.resolve(handle) });
}

function dismiss() {
  return Promise.reject(new DOMException("Dismissed by the test", "AbortError"));
}

/** The user dismisses every save dialog from now on. */
export function dismissDialog() {
  Object.assign(globalThis, { showSaveFilePicker: dismiss });
}

function changeStorage(change: (database: IDBDatabase) => void) {
  return new Promise<void>((resolve) => {
    const opening = indexedDB.open("rdlit");
    opening.addEventListener("success", () => {
      const { result } = opening;
      change(result);
      // This one starts after the change ended.
      const after = result.transaction(result.objectStoreNames, "readwrite");
      after.addEventListener("complete", () => {
        result.close();
        resolve();
      });
    });
  });
}

/** Removes the first row of a document, as a damaged storage could. */
export function deleteRow(store: string, id: string) {
  return changeStorage((database) => {
    const rows = database.transaction(store, "readwrite").objectStore(store);
    const range = store === "snapshots" ? id : IDBKeyRange.bound([id], [id, []]);
    const first = rows.getAllKeys(range, 1);
    first.addEventListener("success", () => {
      for (const key of first.result) rows.delete(key);
    });
  });
}

/** Stores a wrong number of steps that are done. */
export function damageSnapshot(document: string, done: number) {
  return changeStorage((database) => {
    const rows = database.transaction("snapshots", "readwrite").objectStore("snapshots");
    const row = rows.get(document);
    row.addEventListener("success", () => rows.put({ ...row.result, done }));
  });
}

export function damageFileRow(document: string) {
  return changeStorage((database) => {
    database.transaction("files", "readwrite").objectStore("files").put({ document, file: 0 });
  });
}

/** Leaves the save dialog open until the returned function chooses the file. */
export function holdDialog(handle: FileSystemFileHandle) {
  const { promise, resolve } = Promise.withResolvers<FileSystemFileHandle>();
  Object.assign(globalThis, { showSaveFilePicker: () => promise });
  return () => resolve(handle);
}

/** How many stored documents have each file. */
export async function ownersOf(names: readonly string[]) {
  const root = await navigator.storage.getDirectory();
  const rows = await new Promise<unknown[]>((resolve) => {
    void changeStorage((database) => {
      const all = database.transaction("files").objectStore("files").getAll();
      all.addEventListener("success", () => resolve(all.result));
    });
  });
  const handles = rows.flatMap((row) =>
    Predicate.hasProperty(row, "handle") && row.handle instanceof FileSystemFileHandle
      ? [row.handle]
      : [],
  );
  return Promise.all(
    names.map(async (name) => {
      const file = await root.getFileHandle(name);
      const same = await Promise.all(handles.map((handle) => handle.isSameEntry(file)));
      return same.filter(Boolean).length;
    }),
  );
}

export async function countLocks() {
  const locks = await navigator.locks.query();
  return (locks.held?.length ?? 0) + (locks.pending?.length ?? 0);
}

/** Holds the next document that opens just before it tells other tabs that it is open. */
export function holdOpening() {
  const reached = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const request = navigator.locks.request.bind(navigator.locks);
  Object.assign(navigator.locks, {
    request: async (name: string, options: LockOptions, run: LockGrantedCallback<unknown>) => {
      if (name.startsWith("rdlit:open:")) {
        reached.resolve();
        await released.promise;
      }
      return request(name, options, run);
    },
  });
  return { reached: reached.promise, release: () => released.resolve() };
}

/** The locks that a tab waits for. */
export async function awaitedLocks() {
  const { pending = [] } = await navigator.locks.query();
  return pending.map(({ name }) => name);
}

/** Waits until a tab waits for this lock. */
export async function untilAwaited(lock: string) {
  while (!(await awaitedLocks()).includes(lock));
}
