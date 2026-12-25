import { Data, Deferred, Duration, Effect, Latch, Queue } from "effect";
import type { Change, Editable, Update } from "#features/documents";
import { Drift } from "./drift.ts";
import type { Issue } from "./issues.ts";
import { declarationAt, registersAt } from "./ownership.ts";
import type { Answer, Request } from "./reader.ts";
import { Sheet, type Declaration, type Span } from "./sheet.ts";

/** Each limit that ends doubles the next one, so a slow computer gets its answer in the end. */
const BASE_LIMIT = Duration.seconds(10);
const LIMIT_PER_CHARACTER = Duration.micros(10n);
const MOST_FAILURES = 3;
/** The Worker takes a whole text faster than more changes than this. */
const MOST_CHANGES = 1000;

/**
 * - `reading`: the map or the errors belong to an older text.
 * - `ready`: they belong to the current text.
 * - `stopped`: the compiler gave up on this text. The next edit or `retry` starts it again.
 */
export type Progress = "reading" | "ready" | "stopped";

export interface Compiled {
  readonly progress: Progress;
  /** The last map without errors, or an incomplete one if the page had none to show. */
  readonly sheet: Sheet | undefined;
  /** The errors of the last text that has an answer. */
  readonly issues: readonly Issue[];
  /** The revision that `issues` belongs to, or -1. */
  readonly revision: number;
}

export interface Compiler {
  readonly compiled: () => Compiled;
  readonly retry: () => void;
  /** Where a part of the text of `sheet` is now, or `undefined` if nothing of it is left. */
  readonly spanInText: (span: Span) => Span | undefined;
  /** The smallest declaration around a place, also at its two ends. Newer text belongs to none. */
  readonly declarationAt: (position: number) => Declaration | undefined;
  /** The registers that an error belongs to. */
  readonly registersAt: (error: Span) => readonly number[];
  /** From the text of `issues` to the current one. */
  readonly toCurrent: (position: number) => number;
}

class WorkerFailed extends Data.TaggedError("WorkerFailed")<{
  readonly reason: "crash" | "timeout";
}> {}

const crashed = new WorkerFailed({ reason: "crash" });

/** Answers one request at a time. After a failure it takes no more requests. */
const startWorker = Effect.gen(function* () {
  const worker = yield* Effect.acquireRelease(
    Effect.try({
      try: () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
      catch: () => crashed,
    }),
    (started) => Effect.sync(() => started.terminate()),
  );
  const failure = yield* Deferred.make<never, WorkerFailed>();
  const answers = yield* Queue.unbounded<Answer>();
  const fail = (event: Event) => {
    event.preventDefault();
    Deferred.doneUnsafe(failure, crashed);
  };
  worker.addEventListener("message", ({ data }: MessageEvent<Answer>) =>
    Queue.offerUnsafe(answers, data),
  );
  worker.addEventListener("messageerror", fail);
  worker.addEventListener("error", fail);

  return Effect.fnUntraced(function* (request: Request, limit: Duration.Duration) {
    yield* Effect.try({ try: () => worker.postMessage(request), catch: () => crashed });
    return yield* Queue.take(answers).pipe(
      Effect.raceFirst(Deferred.await(failure)),
      Effect.timeoutOrElse({
        duration: limit,
        orElse: () => Effect.fail(new WorkerFailed({ reason: "timeout" })),
      }),
    );
  });
});

/** Other updates tell only what storage or another tab did. */
function followText(document: Editable, listener: (update: Update) => void) {
  return Effect.acquireRelease(
    Effect.sync(() =>
      document.subscribe((update) => {
        if (update.changes.length > 0) listener(update);
      }),
    ),
    (unsubscribe) => Effect.sync(unsubscribe),
  );
}

/**
 * Keeps the map of a document up to date in a Worker, until the scope closes. Only one text is in
 * work at a time, and the next one is always the newest. So answers come in the order of the
 * revisions, and an old one never replaces a newer one.
 */
export const startCompiler = Effect.fnUntraced(function* (
  document: Editable,
  listener: (compiled: Compiled) => void,
) {
  const work = Latch.makeUnsafe(true);
  const sheetDrift = new Drift(document.text().length);
  const issueDrift = new Drift(document.text().length);
  let compiled: Compiled = { progress: "reading", sheet: undefined, issues: [], revision: -1 };
  let hasMap = false;
  let failures = 0;
  let patience = 1;
  /** The edits since the last request to the Worker in use, or `undefined` before the first one. */
  let unsent: Change[] | undefined;

  function show(next: Partial<Compiled>) {
    compiled = { ...compiled, ...next };
    listener(compiled);
  }

  function resume() {
    failures = 0;
    work.openUnsafe();
    if (compiled.progress !== "reading") show({ progress: "reading" });
  }

  function receive({ columns, issues }: Answer, revision: number, length: number) {
    failures = 0;
    issueDrift.settle(revision, length);
    if (columns) {
      sheetDrift.settle(revision, length);
      // A blank text has a map too, but that one is no reason to hide a later one.
      hasMap = issues.length === 0 && columns.kind.length > 0;
    }
    const isNewest = document.view().revision === revision;
    if (isNewest) work.closeUnsafe();
    show({
      progress: isNewest ? "ready" : "reading",
      sheet: columns ? new Sheet(columns) : compiled.sheet,
      issues,
      revision,
    });
  }

  function refuse({ reason }: WorkerFailed) {
    failures += 1;
    if (reason === "timeout") patience *= 2;
    if (failures < MOST_FAILURES) return;
    work.closeUnsafe();
    show({ progress: "stopped" });
  }

  const useWorker = Effect.gen(function* () {
    const ask = yield* startWorker;
    unsent = undefined;
    for (;;) {
      yield* work.await;
      const { revision } = document.view();
      const length = document.length();
      const partial = !hasMap;
      const request: Request =
        unsent && unsent.length <= MOST_CHANGES
          ? { changes: unsent, partial }
          : { text: document.text(), partial };
      unsent = [];
      const limit = Duration.sum(BASE_LIMIT, Duration.times(LIMIT_PER_CHARACTER, length));
      receive(yield* ask(request, Duration.times(limit, patience)), revision, length);
    }
  });

  yield* followText(document, (update) => {
    sheetDrift.add(update);
    issueDrift.add(update);
    unsent = unsent?.concat(update.changes);
    resume();
  });
  yield* work.await.pipe(
    Effect.andThen(Effect.scoped(useWorker)),
    Effect.catch((failed) => Effect.sync(() => refuse(failed))),
    Effect.forever,
    Effect.forkScoped,
  );

  return {
    compiled: () => compiled,
    retry: resume,
    spanInText: (span) => sheetDrift.spanInText(span),
    declarationAt: (position) =>
      compiled.sheet && declarationAt(compiled.sheet, sheetDrift, position),
    registersAt: (error) => (compiled.sheet ? registersAt(compiled.sheet, sheetDrift, error) : []),
    toCurrent: (position) => issueDrift.toText(position),
  } satisfies Compiler;
});
