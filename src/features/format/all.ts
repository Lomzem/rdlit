import { Data, Effect, type Duration } from "effect";
import { askWorker } from "#lib/ask-worker.ts";
import engineUrl from "./engine/engine.wasm?url";
import type { Refusal } from "./engine.ts";
import type { Answer } from "./format.ts";
import type { Indent } from "./indent.ts";
import type { Change } from "./layout.ts";
import type { Range } from "./touched.ts";
import type { Request } from "./worker.ts";

export type { Change, Indent, Range };

/**
 * - `syntax`: the text has syntax errors.
 * - `unsafe`: the formatter would change more than spaces, tabs and line breaks.
 * - `timeout`: the answer took too long.
 * - `unavailable`: the formatter did not load, or it crashed.
 */
export class NotFormatted extends Data.TaggedError("NotFormatted")<{
  readonly reason: Refusal | "timeout" | "unavailable";
}> {}

let loading: Promise<WebAssembly.Module> | undefined;

function loadEngine() {
  if (loading) return loading;
  const load = fetch(engineUrl, { signal: AbortSignal.timeout(60_000) });
  loading = WebAssembly.compileStreaming(load);
  // This runs before any caller learns of the failure, so a retry never joins a failed load.
  loading.catch(() => (loading = undefined));
  return loading;
}

function orUnavailable<A>(run: () => Promise<A>) {
  return Effect.tryPromise({ try: run, catch: () => new NotFormatted({ reason: "unavailable" }) });
}

function ask(request: Request) {
  return Effect.mapError(
    askWorker<Answer>(
      () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
      request,
    ),
    () => new NotFormatted({ reason: "unavailable" }),
  );
}

function answerWithin(limit: Duration.Input, wanted: Omit<Request, "module">) {
  return orUnavailable(loadEngine).pipe(
    Effect.flatMap((module) => ask({ ...wanted, module })),
    Effect.timeoutOrElse({
      duration: limit,
      orElse: () => Effect.fail(new NotFormatted({ reason: "timeout" })),
    }),
    Effect.flatMap((answer) =>
      typeof answer === "string"
        ? Effect.fail(new NotFormatted({ reason: answer }))
        : Effect.succeed(answer),
    ),
  );
}

/**
 * The changes that format the whole text, for one undo step. All offsets refer to `text`. The
 * changes do not overlap and the last one in the text comes first, so applying them one after the
 * other gives the same result. No changes mean that the text is already formatted.
 */
export function formatAll(
  text: string,
  indent: Indent = 4,
): Effect.Effect<readonly Change[], NotFormatted> {
  return answerWithin("10 seconds", { text, indent });
}

/**
 * Like `formatAll`, but only for the lines that the user edited. Lines next to them can follow with
 * their columns, never with their indentation or line breaks.
 */
export function formatTouched(
  text: string,
  ranges: readonly Range[],
): Effect.Effect<readonly Change[], NotFormatted> {
  return answerWithin("2 seconds", { text, ranges });
}
