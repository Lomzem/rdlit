import { Effect, Queue, Schema } from "effect";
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

export function lockNow(name: string) {
  return Effect.promise<Lock | undefined>(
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

export function queueForLock(name: string): Lock & { readonly granted: Promise<void> } {
  const giveUp = new AbortController();
  let release: (() => void) | undefined;
  const granted = new Promise<void>((resolve) => {
    navigator.locks
      .request(name, { signal: giveUp.signal }, () => {
        resolve();
        return new Promise<void>((done) => {
          release = done;
        });
      })
      .catch(() => undefined);
  });
  return {
    granted,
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

export const joinChannel = Effect.fnUntraced(function* (id: DocumentId) {
  const inbox = yield* Queue.unbounded<Message>();
  const channel = yield* Effect.acquireRelease(
    Effect.sync(() => new BroadcastChannel(`rdlit:${id}`)),
    (opened) => Effect.sync(() => opened.close()),
  );
  channel.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
    if (Schema.is(Message)(data)) Queue.offerUnsafe(inbox, data);
  });
  return { inbox, send: (message) => channel.postMessage(message) } satisfies Channel;
});
