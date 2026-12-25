import { Data, Deferred, Duration, Effect, Latch, Queue } from "effect";
import type { Change, Document, Update } from "#features/document";
import { Drift } from "./drift.ts";
import { EditQueue, type Settle } from "./edit-queue.ts";
import type { Declared, MapEdit } from "./edits.ts";
import type { Issue } from "./issues.ts";
import type { Answer, Reading, Request } from "./reader.ts";
import { Sheet, type Declaration, type Span } from "./sheet.ts";

/** Each limit that ends doubles the next one, so a slow computer gets its answer in the end. */
const BASE_LIMIT = Duration.seconds(10);
const LIMIT_PER_CHARACTER = Duration.micros(10n);
const MOST_FAILURES = 3;

/**
 * - `reading`: the map or the errors belong to an older text.
 * - `ready`: they belong to the current text.
 * - `stopped`: the compiler gave up on this text. The next edit or `retry` starts it again.
 */
export type Progress = "reading" | "ready" | "stopped";

export interface Compiled {
  readonly progress: Progress;
  /** The last map without errors, or an incomplete one if there never was such a map. */
  readonly sheet: Sheet | undefined;
  /** The errors of the last text that has an answer. */
  readonly issues: readonly Issue[];
  /** The revision that `issues` belongs to, or -1. */
  readonly revision: number;
}

export interface Compiler {
  readonly compiled: () => Compiled;
  readonly retry: () => void;
  /** From the text of `sheet` to the current one, or `undefined` if an edit removed the place. */
  readonly toText: (position: number, side?: -1 | 1) => number | undefined;
  readonly toSheet: (position: number) => number;
  /** From the text of `issues` to the current one. */
  readonly toCurrent: (position: number) => number;
  /** Where a declaration of `sheet` is in the current text, unless an edit removed it. */
  readonly declared: (declaration: Declaration) => Declared | undefined;
  /**
   * Changes the text as one step of undo, together with its map. The library prepares the edits for
   * the text of that moment. If the text changes meanwhile, it prepares them again. The function
   * that it gives back drops the edits, and says whether the text did not have them yet.
   */
  readonly change: (edits: readonly MapEdit[], label: string, settle: Settle) => () => boolean;
}

function limitFor(length: number) {
  return Duration.sum(BASE_LIMIT, Duration.times(LIMIT_PER_CHARACTER, length));
}

function declaredIn(sheet: Sheet | undefined, drift: Drift, { node, field }: Declaration) {
  if (!sheet) return undefined;
  const spanOf = ({ from, to }: Span): Span | undefined => {
    const start = drift.toText(from);
    return start === undefined ? undefined : { from: start, to: drift.toText(to, -1) ?? start };
  };
  const isField = field >= 0;
  const own = spanOf(isField ? sheet.fieldSpan(node, field) : sheet.span(node));
  const type = spanOf(isField ? sheet.fieldTypeSpan(node, field) : sheet.typeSpan(node));
  const name = isField ? sheet.field(node, field).name.replace(/\[.*$/u, "") : sheet.name(node);
  const instance = sheet
    .usesOf({ node, field })
    .findIndex((use) => use.node === node && use.field === field);
  return own && type && { own, type, name, instance };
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

function subscribe(document: Document, listener: (update: Update) => void) {
  return Effect.acquireRelease(
    Effect.sync(() => document.subscribe(listener)),
    (unsubscribe) => Effect.sync(unsubscribe),
  );
}

/** Runs in the background. After each failure it starts again. */
function restart(run: Effect.Effect<never, WorkerFailed>, onfail: (failed: WorkerFailed) => void) {
  return run.pipe(
    Effect.catch((failed) => Effect.sync(() => onfail(failed))),
    Effect.forever,
    Effect.forkScoped,
  );
}

/**
 * Keeps the map of a document up to date in a Worker, until the scope closes. Only one text is in
 * work at a time, and the next one is always the newest. So answers come in the order of the
 * revisions, and an old one never replaces a newer one.
 */
export const startCompiler = Effect.fnUntraced(function* (
  document: Document,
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
  const queue = new EditQueue();

  function show(next: Partial<Compiled>) {
    compiled = { ...compiled, ...next };
    listener(compiled);
  }

  function resume() {
    failures = 0;
    work.openUnsafe();
    if (compiled.progress !== "reading") show({ progress: "reading" });
  }

  const now = () => ({ revision: document.view().revision, length: document.length() });

  function receive({ columns, issues }: Reading, { revision, length }: ReturnType<typeof now>) {
    issueDrift.settle(revision, length);
    if (columns) {
      sheetDrift.settle(revision, length);
      hasMap ||= issues.length === 0;
    }
    show({
      progress: revision === now().revision ? "ready" : "reading",
      sheet: columns ? new Sheet(columns) : compiled.sheet,
      issues,
      revision,
    });
  }

  /** The text and its map change together, unless the user dropped the edits. */
  function changeText(id: number, answer: Reading) {
    const change = queue.remove(id);
    if (!change) return;
    document.edit(answer.changes ?? [], { label: change.label });
    receive(answer, now());
    change.settle(undefined);
  }

  function refuse({ reason }: WorkerFailed) {
    failures += 1;
    if (reason === "timeout") patience *= 2;
    if (failures < MOST_FAILURES) return;
    work.closeUnsafe();
    if (compiled.progress === "reading") show({ progress: "stopped" });
    queue.refuseAll("Compiler stopped");
  }

  const useWorker = Effect.gen(function* () {
    const ask = yield* startWorker;
    unsent = undefined;
    for (;;) {
      yield* work.await;
      const read = now();
      const change = queue.first;
      const request: Request = {
        ...(unsent ? { changes: unsent } : { text: document.text() }),
        partial: !hasMap,
        ...(change && { edits: change.pending.edits }),
      };
      unsent = [];
      const answer = yield* ask(request, Duration.times(limitFor(read.length), patience));
      failures = 0;
      // After another edit of the text, the loop prepares the same edits again.
      const isCurrent = read.revision === now().revision;
      if ("refused" in answer) {
        if (change && isCurrent) queue.refuse(change.id, answer.refused);
      } else if (!change) receive(answer, read);
      else if (isCurrent) changeText(change.id, answer);
      if (compiled.progress === "ready" && queue.isEmpty) work.closeUnsafe();
    }
  });

  yield* subscribe(document, (update) => {
    sheetDrift.add(update);
    issueDrift.add(update);
    unsent?.push(...update.changes);
    queue.follow(update.changes);
    resume();
  });
  yield* restart(Effect.andThen(work.await, Effect.scoped(useWorker)), refuse);

  return {
    compiled: () => compiled,
    retry: resume,
    toText: (position, side) => sheetDrift.toText(position, side),
    toSheet: (position) => sheetDrift.toSheet(position),
    toCurrent: (position) => issueDrift.toText(position) ?? position,
    declared: (declaration) => declaredIn(compiled.sheet, sheetDrift, declaration),
    change: (edits, label, settle) => {
      const id = queue.add({ edits, label, settle });
      failures = 0;
      work.openUnsafe();
      return () => queue.remove(id) !== undefined;
    },
  } satisfies Compiler;
});
