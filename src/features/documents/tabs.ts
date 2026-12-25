import { Effect, Option, Queue, Schema } from "effect";
import { StorageError } from "./errors.ts";
import type { DocumentId } from "./journal.ts";

const Message = Schema.Union([
  Schema.Struct({ type: Schema.Literal("stored") }),
  Schema.Struct({ type: Schema.Literal("ask"), tab: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("refuse"),
    tab: Schema.String,
    reason: Schema.Literals(["quota", "blocked", "gone"]),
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

export function queueForLock(name: string): QueuedLock {
  const giveUp = new AbortController();
  let release: (() => void) | undefined;
  const granted = new Promise<void>((resolve, reject) => {
    navigator.locks
      .request(name, { signal: giveUp.signal }, () => {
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

export interface Channel {
  readonly inbox: Queue.Dequeue<Message>;
  readonly send: (message: Message) => void;
}

/** Without data for this site there are no other tabs to talk to, so the channel stays silent. */
export const joinChannel = Effect.fnUntraced(function* (id: DocumentId) {
  const inbox = yield* Queue.unbounded<Message>();
  const channel = yield* Effect.acquireRelease(
    Effect.option(Effect.try(() => new BroadcastChannel(`rdlit:${id}`))),
    (opened) => Effect.sync(() => Option.getOrUndefined(opened)?.close()),
  ).pipe(Effect.map(Option.getOrUndefined));
  channel?.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
    if (Schema.is(Message)(data)) Queue.offerUnsafe(inbox, data);
  });
  return { inbox, send: (message) => channel?.postMessage(message) } satisfies Channel;
});
