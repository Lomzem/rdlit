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
      const error = new DOMException("Refused by the replay", "QuotaExceededError");
      Object.defineProperty(transaction, "error", { value: error });
      transaction.abort();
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

export function deliverNews() {
  const news = undelivered.splice(0);
  for (const deliver of news) deliver();
  return news.length > 0;
}

type FileStep = "opening" | "closed";
let fileStep: { readonly at: FileStep; readonly go: () => void } | undefined;

function stopAt(at: FileStep) {
  return new Promise<void>((resolve) => {
    fileStep = {
      at,
      go: () => {
        fileStep = undefined;
        resolve();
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

/** The user chooses this file in every save dialog from now on. No test can use the real dialog. */
export function chooseInDialog(handle: FileSystemFileHandle) {
  Object.assign(globalThis, { showSaveFilePicker: () => Promise.resolve(handle) });
}
