import { Effect, Option, Queue, Schema } from "effect";
import { StorageError } from "./errors.ts";
import type { DocumentId } from "./journal.ts";

const LOCK_LIMIT = "5 seconds";

/** An attempt is one call of `takeOver`, so a late answer cannot end the next one. */
const Message = Schema.Union([
  Schema.Struct({ type: Schema.Literal("stored") }),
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
  /** Also gives up while the lock is not granted. */
  readonly release: () => void;
}

/** A browser that keeps no data for this site also refuses its locks. */
function askForLock<A>(ask: () => Promise<A>) {
  return Effect.tryPromise({ try: ask, catch: () => new StorageError({ reason: "gone" }) });
}

export function lockNow(name: string) {
  return askForLock<Lock | undefined>(
    () =>
      new Promise((resolve, reject) => {
        navigator.locks
          .request(name, { ifAvailable: true }, (lock) => {
            if (lock === null) return resolve(undefined);
            return new Promise<void>((release) => resolve({ release }));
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
  let release: (() => void) | undefined;
  const granted = new Promise<void>((resolve, reject) => {
    navigator.locks
      .request(name, { mode, signal: giveUp.signal }, () => {
        resolve();
        return new Promise<void>((done) => {
          release = done;
        });
      })
      .catch(reject);
  });
  // Nobody waits any more after a release, which rejects too.
  granted.catch(() => undefined);
  return {
    granted: askForLock(() => granted),
    release: () => {
      giveUp.abort();
      release?.();
    },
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
    ({ release }) => Effect.sync(release),
  ).pipe(
    Effect.tap(({ granted }) => granted),
    Effect.timeoutOrElse({
      duration: LOCK_LIMIT,
      orElse: () => Effect.fail(new StorageError({ reason: "blocked" })),
    }),
  );
}

/** Tells other tabs that this one has the document open. */
export function markOpen(id: DocumentId) {
  return holdLock(openLock(id), "shared");
}

/** One tab at a time finds out which document has a file, or makes one for it. */
export const identifying = holdLock("rdlit:identify", "exclusive");

/** Locks a document that no tab has open. */
export const lockClosed = Effect.fnUntraced(function* (id: DocumentId) {
  const everyone = yield* lockNow(openLock(id));
  const writer = everyone && (yield* lockNow(writerLock(id)));
  if (writer === undefined) {
    everyone?.release();
    return undefined;
  }
  return {
    release: () => {
      everyone?.release();
      writer.release();
    },
  } satisfies Lock;
});

function hasWriterLock(id: DocumentId, state: keyof LockManagerSnapshot) {
  return Effect.promise(async () => {
    const { [state]: locks = [] } = await navigator.locks.query();
    return locks.some(({ name }) => name === writerLock(id));
  });
}

/** Whether a tab still waits to become the writer. */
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
