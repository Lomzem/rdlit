import { Data, Effect } from "effect";

export class WorkerFailed extends Data.TaggedError("WorkerFailed")<{ readonly cause?: unknown }> {}

function orFailed<A>(run: () => Promise<A>) {
  return Effect.tryPromise({ try: run, catch: (cause) => new WorkerFailed({ cause }) });
}

/** Each request has its own Worker, so a stuck one cannot delay another request. */
export const askWorker = Effect.fnUntraced(function* <Answer>(
  start: () => Worker,
  request: unknown,
) {
  const worker = yield* Effect.acquireRelease(
    Effect.try({ try: start, catch: (cause) => new WorkerFailed({ cause }) }),
    (started) => Effect.sync(() => started.terminate()),
  );
  return yield* orFailed(
    () =>
      new Promise<Answer>((resolve, reject) => {
        worker.addEventListener("message", ({ data }: MessageEvent<Answer>) => resolve(data));
        worker.addEventListener("messageerror", reject);
        worker.addEventListener("error", (event) => {
          event.preventDefault();
          reject(event);
        });
        worker.postMessage(request);
      }),
  );
}, Effect.scoped);
