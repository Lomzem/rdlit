import { Effect } from "effect";
import type { Change } from "#features/documents";
import type { PreviewRequest } from "./reader.ts";

/**
 * Shows what edits do to a declaration, while the user types. It has its own Worker, which starts
 * with the first request, because the one of the compiler can be busy with a large file. Only the
 * last request gets an answer. Without a Worker there is none, and nothing depends on it.
 */
export const startPreview = Effect.gen(function* () {
  let worker: Worker | undefined;
  let waiting = 0;
  let listener: ((changes: readonly Change[]) => void) | undefined;

  function start() {
    const started = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    started.addEventListener("message", ({ data }: MessageEvent<readonly Change[]>) => {
      waiting -= 1;
      if (waiting === 0) listener?.(data);
    });
    started.addEventListener("error", (event) => {
      event.preventDefault();
      started.terminate();
      worker = undefined;
      waiting = 0;
    });
    return started;
  }

  yield* Effect.addFinalizer(() => Effect.sync(() => worker?.terminate()));

  return (request: PreviewRequest, show: (changes: readonly Change[]) => void) => {
    worker ??= start();
    waiting += 1;
    listener = show;
    worker.postMessage(request);
  };
});

export type Preview = Effect.Success<typeof startPreview>;
