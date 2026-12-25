import { Effect, Option, Queue, Schema } from "effect";
import { StorageError } from "./errors.ts";
import type { DocumentId } from "./journal.ts";

const LOCK_LIMIT = "5 seconds";

/** An attempt is one call of `takeOver`, so a late answer cannot end the next one. */
const Message = Schema.Union([
  Schema.Struct({ type: Schema.Literal("stored"), revision: Schema.Number }),
  /** A save wrote or emptied a file, which can belong to another document. */
  Schema.Struct({ type: Schema.Literal("disk"), from: Schema.String }),
  Schema.Struct({ type: Schema.Literal("ask"), attempt: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("refuse"),
    attempt: Schema.String,
    reason: Schema.Literals(["quota", "blocked", "gone", "damaged"]),
  }),
]);
export type Message = typeof Message.Type;

/** The browser lets go of the lock of a tab that crashes or closes. */
export interface Lock {
  /**
   * Also gives up while the lock is not granted. Ends when the browser has the lock back, because
   * a request before that still finds it taken.
   */
  readonly release: Effect.Effect<void>;
}

/** A browser that keeps no data for this site also refuses its locks. */
function askForLock<A>(ask: () => Promise<A>) {
  return Effect.tryPromise({ try: ask, catch: () => new StorageError({ reason: "gone" }) });
}

function givenBack(free: () => void, ended: () => Promise<unknown>): Lock["release"] {
  return Effect.promise(async () => {
    free();
    await ended();
  });
}

export function lockNow(name: string) {
  return askForLock<Lock | undefined>(
    () =>
      new Promise((resolve, reject) => {
        const ended = navigator.locks
          .request(name, { ifAvailable: true }, (lock) => {
            if (lock === null) return resolve(undefined);
            return new Promise<void>((free) => resolve({ release: givenBack(free, () => ended) }));
          })
          .catch(reject);
      }),
  );
}

export interface QueuedLock extends Lock {
  readonly granted: Effect.Effect<void, StorageError>;
}

export function queueForLock(name: string, mode: LockMode = "exclusive"): QueuedLock {
  const giveUp = new AbortController();
  // Freed before the grant, the lock ends at once: `abort` comes too late for a grant on its way.
  const freed = Promise.withResolvers<undefined>();
  const granted = Promise.withResolvers<undefined>();
  const request = async () => {
    await navigator.locks.request(name, { mode, signal: giveUp.signal }, () => {
      granted.resolve(undefined);
      return freed.promise;
    });
  };
  const ended = request().catch(granted.reject);
  // Nobody waits any more after a release, which rejects too.
  granted.promise.catch(() => undefined);
  const free = () => {
    giveUp.abort();
    freed.resolve(undefined);
  };
  return {
    granted: askForLock(() => granted.promise),
    release: givenBack(free, () => ended),
  };
}

export function writerLock(id: DocumentId) {
  return `rdlit:write:${id}`;
}

function openLock(id: DocumentId) {
  return `rdlit:open:${id}`;
}

/** Waits for a lock that other tabs hold only for a moment. */
function holdLock(name: string, mode: LockMode) {
  return Effect.acquireRelease(
    Effect.sync(() => queueForLock(name, mode)),
    ({ release }) => release,
  ).pipe(
    Effect.tap(({ granted, release }) =>
      granted.pipe(
        Effect.timeoutOrElse({
          duration: LOCK_LIMIT,
          orElse: () => Effect.fail(new StorageError({ reason: "blocked" })),
        }),
        Effect.onError(() => release),
      ),
    ),
  );
}

/** Tells other tabs that this one has the document open. */
export function markOpen(id: DocumentId) {
  return holdLock(openLock(id), "shared");
}

/** One tab at a time finds out which document has a file, or makes one for it. */
export const identifying = holdLock("rdlit:identify", "exclusive");

export function holdNow(name: string) {
  return Effect.acquireRelease(lockNow(name), (lock) => lock?.release ?? Effect.void);
}

/** Keeps a document closed in all tabs. Returns false if one of them has it open. */
export const holdClosed = Effect.fnUntraced(function* (id: DocumentId) {
  return Boolean((yield* holdNow(openLock(id))) && (yield* holdNow(writerLock(id))));
});

function hasWriterLock(id: DocumentId, state: keyof LockManagerSnapshot) {
  return askForLock(async () => {
    const { [state]: locks = [] } = await navigator.locks.query();
    return locks.some(({ name }) => name === writerLock(id));
  });
}

export function isAwaited(id: DocumentId) {
  return hasWriterLock(id, "pending");
}

export function isWritten(id: DocumentId) {
  return hasWriterLock(id, "held");
}

const EVERYONE = "everyone";

/** Hears what concerns the open documents of all tabs. */
export function joinEveryone(inbox: Queue.Queue<Message>) {
  return joinChannel(EVERYONE, inbox);
}

/** Works also after the document closed. */
export const tellEveryone = (message: Message) =>
  Effect.ignore(
    Effect.try(() => {
      const channel = new BroadcastChannel(`rdlit:${EVERYONE}`);
      channel.postMessage(message);
      channel.close();
    }),
  );

export interface Channel {
  readonly send: (message: Message) => void;
}

/** Without data for this site there are no other tabs to talk to, so the channel stays silent. */
export const joinChannel = Effect.fnUntraced(function* (name: string, inbox: Queue.Queue<Message>) {
  const channel = yield* Effect.acquireRelease(
    Effect.option(Effect.try(() => new BroadcastChannel(`rdlit:${name}`))),
    (opened) => Effect.sync(() => Option.getOrUndefined(opened)?.close()),
  ).pipe(Effect.map(Option.getOrUndefined));
  channel?.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
    if (Schema.is(Message)(data)) Queue.offerUnsafe(inbox, data);
  });
  return { send: (message) => channel?.postMessage(message) } satisfies Channel;
});
