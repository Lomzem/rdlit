import { Predicate } from "effect";

/**
 * Holds the write transactions and file writes of one tab, so that a replay chooses when each one
 * ends. It changes only the browser's own objects, before the module uses them.
 */
interface HeldTransaction {
  readonly commit: () => Promise<"durable" | "aborted">;
  /** Ends the transaction as the browser does when the quota is used up. */
  readonly refuse: () => Promise<"durable" | "aborted">;
  /** Ends the transaction, unless it is on disk, as the browser does when the storage goes away. */
  readonly lose: () => Promise<"durable" | "aborted">;
  readonly acknowledge: () => void;
}

function wrap<T, K extends keyof T>(target: T, name: K, around: (original: T[K]) => T[K]) {
  target[name] = around(target[name]);
}

let held: HeldTransaction | undefined;
/** Whether the held transaction is not on its way to the disk, and so blocks each read. */
let blocks = false;
/** The write transactions that began, until the module hears how they ended. */
let storing = 0;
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

function abort(transaction: IDBTransaction, reason: "QuotaExceededError" | "UnknownError") {
  const error = new DOMException("Refused by the test", reason);
  Object.defineProperty(transaction, "error", { value: error });
  transaction.abort();
}

function hold(transaction: IDBTransaction) {
  const commit = transaction.commit.bind(transaction);
  let free = false;
  let delivered = false;
  storing += 1;
  // This listener is the first one, so the module does not see the event yet.
  const ended = new Promise<"durable" | "aborted">((resolve) => {
    transaction.addEventListener("complete", (event) => {
      if (delivered) return;
      event.stopImmediatePropagation();
      resolve("durable");
    });
    transaction.addEventListener("abort", () => {
      held = undefined;
      blocks = false;
      storing -= 1;
      resolve("aborted");
    });
  });
  const mine: HeldTransaction = {
    commit: () => {
      free = true;
      blocks = false;
      return ended;
    },
    refuse: () => {
      abort(transaction, "QuotaExceededError");
      return ended;
    },
    lose: () => {
      if (!free) abort(transaction, "UnknownError");
      return ended;
    },
    acknowledge: () => {
      held = undefined;
      delivered = true;
      storing -= 1;
      transaction.dispatchEvent(new Event("complete"));
    },
  };
  transaction.commit = () => {
    held = mine;
    blocks = true;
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
            if (refusing && mode === "readwrite") abort(transaction, "QuotaExceededError");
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

/** Runs `before` at the next transaction of this mode. */
function atTransaction(
  wanted: IDBTransactionMode,
  before: (database: IDBDatabase, begin: () => IDBTransaction) => IDBTransaction,
) {
  let isDone = false;
  wrap(
    IDBDatabase.prototype,
    "transaction",
    (begin) =>
      function (this: IDBDatabase, stores, mode, options) {
        const now = () => begin.call(this, stores, mode, options);
        if (isDone || mode !== wanted) return now();
        isDone = true;
        return before(this, now);
      },
  );
}

/** Storage loses the document just before the next store, and no tab hears of it. */
export function loseDocumentBeforeStore(id: string) {
  atTransaction("readwrite", (database, begin) => {
    const transaction = database.transaction(database.objectStoreNames, "readwrite");
    for (const name of database.objectStoreNames)
      transaction.objectStore(name).delete(rowsOf(name, id));
    return begin();
  });
}

/** Storage goes away right after the next read, before the module hears the answer. */
export function deleteStorageAfterRead() {
  atTransaction("readonly", (database, begin) => {
    const transaction = begin();
    transaction.addEventListener("complete", () => {
      void deleteStorage();
      database.dispatchEvent(new Event("versionchange"));
    });
    return transaction;
  });
}

/** The module hears the answer to the next read late. */
export function holdReadAnswer() {
  const point = stopPoint();
  atTransaction("readonly", (_, begin) => {
    const transaction = begin();
    transaction.addEventListener("complete", (event) => {
      if (!event.isTrusted) return;
      event.stopImmediatePropagation();
      void point.stop().then(() => transaction.dispatchEvent(new Event("complete")));
    });
    return transaction;
  });
  return point;
}

export function endedReads() {
  return reads.active === 0 ? reads.ended : 0;
}

/** Whether a store began, also if it has not come to its `commit` yet. */
export function isStoring() {
  return storing > 0;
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

const RETRIES = new Set([100, 200, 400, 800, 1600, 3200]);
const retries: (() => void)[] = [];

/**
 * No retry of the module begins by itself. At a time that nobody chose, it can wait for the lane
 * before the next question of another tab, and the module then answers that one a store later.
 */
export function holdRetries() {
  const start = globalThis.setTimeout.bind(globalThis);
  Object.assign(globalThis, {
    setTimeout: (run: () => void, delay = 0) => {
      if (!RETRIES.has(delay)) return start(run, delay);
      retries.push(run);
      return start(() => undefined);
    },
  });
}

/** Lets the retries go that wait for their time. */
export function retry() {
  for (const run of retries.splice(0)) run();
}

/** Ends when the document of this tab has the next question for its lock. */
export async function hearQuestion(id: string) {
  const channel = new BroadcastChannel(`rdlit:${id}`);
  await new Promise<void>((resolve) => {
    channel.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
      if (Predicate.hasProperty(data, "type") && data.type === "ask") resolve();
    });
  });
  channel.close();
  await new Promise((resolve) => setTimeout(resolve));
}

/** Another tab changed a file. */
export function tellAboutDisk() {
  const everyone = new BroadcastChannel("rdlit:everyone");
  everyone.postMessage({ type: "disk", from: "another tab" });
  everyone.close();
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

/** The next file write replaces the file only when the test goes on. No abort stops it then. */
export function holdFileClose() {
  const point = stopPoint();
  wrap(
    FileSystemFileHandle.prototype,
    "createWritable",
    (create) =>
      async function (this: FileSystemFileHandle, options) {
        wrap(FileSystemFileHandle.prototype, "createWritable", () => create);
        const stream = await create.call(this, options);
        const close = stream.close.bind(stream);
        stream.close = () => {
          const closing = point.stop().then(close);
          stream.abort = () => closing;
          return closing;
        };
        return stream;
      },
  );
  return point;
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

/** Does nothing if there is no storage, and does not make one. */
function changeStorage(change: (database: IDBDatabase) => void) {
  return new Promise<void>((resolve) => {
    const opening = indexedDB.open("rdlit");
    opening.addEventListener("upgradeneeded", () => opening.transaction?.abort());
    opening.addEventListener("error", () => resolve());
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

function rowsOf(store: string, id: string) {
  return ["documents", "snapshots"].includes(store) ? id : IDBKeyRange.bound([id], [id, []]);
}

/** Removes the first row of a document, as a damaged storage could. */
export function deleteRow(store: string, id: string) {
  return changeStorage((database) => {
    const rows = database.transaction(store, "readwrite").objectStore(store);
    const first = rows.getAllKeys(rowsOf(store, id), 1);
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
    database.transaction("documents", "readwrite").objectStore("documents").put({ id: document });
  });
}

/** Leaves the save dialog open until the returned function chooses the file. */
export function holdDialog(handle: FileSystemFileHandle) {
  const { promise, resolve } = Promise.withResolvers<FileSystemFileHandle>();
  Object.assign(globalThis, { showSaveFilePicker: () => promise });
  return () => resolve(handle);
}

const IDENTIFY = "rdlit:identify";
const writerLock = (id: string) => `rdlit:write:${id}`;
const openLock = (id: string) => `rdlit:open:${id}`;

/** How many stored documents have each file. */
export async function ownersOf(names: readonly string[]) {
  const root = await navigator.storage.getDirectory();
  const rows = await new Promise<unknown[]>((resolve) => {
    void changeStorage((database) => {
      const all = database.transaction("documents").objectStore("documents").getAll();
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
      if (name.startsWith(openLock(""))) {
        reached.resolve();
        await released.promise;
      }
      return request(name, options, run);
    },
  });
  return { reached: reached.promise, release: () => released.resolve() };
}

async function hasLock(state: keyof LockManagerSnapshot, lock: string) {
  const { [state]: locks = [] } = await navigator.locks.query();
  return locks.some(({ name }) => name === lock);
}

/** No tab can look for the document of a file while this runs. */
export function whileIdentifying<A>(run: () => Promise<A>) {
  return navigator.locks.request(IDENTIFY, run);
}

/** Whether a tab looks for the document of a file, or waits for that. */
export async function isIdentifying() {
  return (await hasLock("held", IDENTIFY)) || (await hasLock("pending", IDENTIFY));
}

export async function untilIdentifying() {
  while (!(await hasLock("pending", IDENTIFY)));
}

/** Whether a tab waits to write the document. */
export function isWriterAwaited(id: string) {
  return hasLock("pending", writerLock(id));
}

export function hasWriter(id: string) {
  return hasLock("held", writerLock(id));
}

/** Whether a tab has the document open, or keeps it closed. */
export function isMarked(id: string) {
  return hasLock("held", openLock(id));
}

/** Lets a test decide when a call goes on that reached this point. */
function stopPoint() {
  const reached = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  const stop = () => {
    reached.resolve();
    return released.promise;
  };
  return { stop, reached: reached.promise, release: () => released.resolve() };
}

/** Runs `before` at the next read of a file. */
function atFileRead(before: () => Promise<void>) {
  wrap(
    FileSystemFileHandle.prototype,
    "getFile",
    (read) =>
      async function (this: FileSystemFileHandle) {
        wrap(FileSystemFileHandle.prototype, "getFile", () => read);
        await before();
        return read.call(this);
      },
  );
}

/** The disk answers the next read late. */
export function holdFileRead() {
  const point = stopPoint();
  atFileRead(point.stop);
  return point;
}

/** The disk answers the next read late, and with an error. */
export function holdFailedRead(name: string) {
  const point = stopPoint();
  atFileRead(async () => {
    await point.stop();
    throw new DOMException("Refused by the test", name);
  });
  return point;
}

/** The module gets the text of the next read late. */
export function holdFileText() {
  const point = stopPoint();
  wrap(
    Blob.prototype,
    "arrayBuffer",
    (read) =>
      async function (this: Blob) {
        wrap(Blob.prototype, "arrayBuffer", () => read);
        const bytes = await read.call(this);
        await point.stop();
        return bytes;
      },
  );
  return point;
}

/** Holds the hash of the text that the next save is going to write. It reads the file before. */
export function holdEncoding() {
  const point = stopPoint();
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  let hashes = 0;
  crypto.subtle.digest = async (...input) => {
    hashes += 1;
    if (hashes === 2) await point.stop();
    return digest(...input);
  };
  return point;
}

/** No read of a file with this name ends any more, as on a network drive that went away. */
export function stopDisk(name: string) {
  wrap(
    FileSystemFileHandle.prototype,
    "getFile",
    (read) =>
      function (this: FileSystemFileHandle) {
        return this.name === name ? new Promise(() => undefined) : read.call(this);
      },
  );
}

/** The disk answers each step of a read only after `delay` ms. */
export function slowDisk(delay: number) {
  const wait = () => new Promise((resolve) => setTimeout(resolve, delay));
  FileSystemFileHandle.prototype.queryPermission = async () => {
    await wait();
    return "granted";
  };
  wrap(
    FileSystemFileHandle.prototype,
    "getFile",
    (read) =>
      function (this: FileSystemFileHandle) {
        return wait().then(() => read.call(this));
      },
  );
  wrap(
    Blob.prototype,
    "arrayBuffer",
    (read) =>
      function (this: Blob) {
        return wait().then(() => read.call(this));
      },
  );
}

/** Counts how often the text of a small file is read from now on. */
export function countFileReads() {
  let begun = 0;
  wrap(
    Blob.prototype,
    "arrayBuffer",
    (read) =>
      function (this: Blob) {
        begun += 1;
        return read.call(this);
      },
  );
  return () => begun;
}

/** The next read of a file fails. */
export function failFileRead() {
  atFileRead(() => Promise.reject(new DOMException("Refused by the test", "NotReadableError")));
}

/** The browser asks the user at each save, who allows it when the test goes on. */
export function holdPermission() {
  const point = stopPoint();
  FileSystemFileHandle.prototype.requestPermission = async () => {
    await point.stop();
    return "granted";
  };
  return point;
}

/** The browser allows each save at once, so a save has no reason to wait. */
export function allowAtOnce() {
  FileSystemFileHandle.prototype.requestPermission = () => Promise.resolve("granted");
}

/** Deletes the storage behind the next look at the locks, which ends when the page `noticed`. */
export function deleteStorageAtLockQuery(noticed: () => Promise<void>) {
  const query = navigator.locks.query.bind(navigator.locks);
  navigator.locks.query = async () => {
    navigator.locks.query = query;
    const answer = await query();
    void deleteStorage();
    await noticed();
    return answer;
  };
}

/** The browser grants the next lock at once, but this tab hears it late. */
export function holdGrant() {
  const point = stopPoint();
  const request = navigator.locks.request.bind(navigator.locks);
  Object.assign(navigator.locks, {
    request: (name: string, options: LockOptions, run: LockGrantedCallback<unknown>) => {
      if (!name.startsWith(writerLock(""))) return request(name, options, run);
      return request(name, options, async (lock) => {
        await point.stop();
        return run(lock);
      });
    },
  });
  return point;
}

let working = 0;

function track<T>(answer: Promise<T>) {
  working += 1;
  const end = () => {
    working -= 1;
  };
  answer.then(end, end);
  return answer;
}

/** Counts the calls of this tab that the browser has not answered. */
export function watchWork() {
  wrap(
    FileSystemFileHandle.prototype,
    "queryPermission",
    (query) =>
      function (this: FileSystemFileHandle, descriptor) {
        return track(query?.call(this, descriptor) ?? Promise.resolve("granted"));
      },
  );
  wrap(
    FileSystemFileHandle.prototype,
    "getFile",
    (read) =>
      function (this: FileSystemFileHandle) {
        return track(read.call(this));
      },
  );
  wrap(
    FileSystemFileHandle.prototype,
    "isSameEntry",
    (compare) =>
      function (this: FileSystemFileHandle, other) {
        return track(compare.call(this, other));
      },
  );
  wrap(
    Blob.prototype,
    "arrayBuffer",
    (read) =>
      function (this: Blob) {
        return track(read.call(this));
      },
  );
  wrap(
    SubtleCrypto.prototype,
    "digest",
    (digest) =>
      function (this: SubtleCrypto, algorithm, data) {
        return track(digest.call(this, algorithm, data));
      },
  );
  const query = navigator.locks.query.bind(navigator.locks);
  const request = navigator.locks.request.bind(navigator.locks);
  Object.assign(navigator.locks, {
    query: () => track(query()),
    request: (name: string, options: LockOptions, run: LockGrantedCallback<unknown>) => {
      const granted = Promise.withResolvers<void>();
      void track(granted.promise);
      const ended = request(name, options, (lock) => {
        granted.resolve();
        return run(lock);
      });
      ended.catch(() => granted.resolve());
      return ended;
    },
  });
  const open = indexedDB.open.bind(indexedDB);
  indexedDB.open = (name, version) => {
    const opening = open(name, version);
    const answered = Promise.withResolvers<void>();
    void track(answered.promise);
    for (const event of ["success", "error"])
      opening.addEventListener(event, () => answered.resolve());
    return opening;
  };
}

/** Waits until this tab waits only for the test, for another tab or for a timer. */
export async function untilIdle() {
  for (let quiet = 0; quiet < 3; quiet += 1) {
    await new Promise((resolve) => setTimeout(resolve));
    if (working > 0 || (reads.active > 0 && !blocks)) quiet = 0;
  }
}

/** Deletes the whole storage, as a browser does that needs room. */
export function deleteStorage() {
  return new Promise<void>((resolve) => {
    indexedDB.deleteDatabase("rdlit").addEventListener("success", () => resolve());
  });
}

/** The storage answers an upgrade that never ends well, as for a newer version of the app. */
export function warnOfUpgrade() {
  const opening = indexedDB.open("rdlit", 1000);
  opening.addEventListener("upgradeneeded", () => opening.transaction?.abort());
}

/** The revision and the file that storage holds for a document. */
export async function storedRow(id: string) {
  const found: unknown[] = [];
  let entries = 0;
  await changeStorage((database) => {
    const transaction = database.transaction(database.objectStoreNames);
    for (const name of ["documents", "snapshots"]) {
      const reading = transaction.objectStore(name).get(id);
      reading.addEventListener("success", () => found.push(reading.result));
    }
    const counting = transaction.objectStore("journal").count(IDBKeyRange.bound([id], [id, []]));
    counting.addEventListener("success", () => {
      entries = counting.result;
    });
  });
  const [row, snapshot] = found;
  if (!Predicate.hasProperty(snapshot, "seq")) return { revision: -1, file: "" };
  const handle = Predicate.hasProperty(row, "handle") && row.handle;
  const file = handle instanceof FileSystemFileHandle ? handle.name : "";
  return { revision: Number(snapshot.seq) + entries, file };
}
