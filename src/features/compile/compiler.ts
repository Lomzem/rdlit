import { Data, Deferred, Duration, Effect, Latch, Queue } from "effect";
import type { Change, Editable, Update } from "#features/documents";
import { Drift } from "./drift.ts";
import { EditQueue, type EditRefused, type Settle } from "./edit-queue.ts";
import type { Declared, MapEdit } from "./edits.ts";
import type { Issue } from "./issues.ts";
import { declarationAt, registersAt } from "./ownership.ts";
import type { Answer, Reading, Request } from "./reader.ts";
import { Sheet, type Declaration, type Span } from "./sheet.ts";

interface Shown {
  readonly compiled: () => Compiled;
  readonly sheetDrift: Drift;
  readonly issueDrift: Drift;
}

/** The way between the current text and the texts of the shown map and issues. */
function placesOf({ compiled, sheetDrift, issueDrift }: Shown) {
  return {
    spanInText: (span) => sheetDrift.spanInText(span),
    declarationAt: (position) => {
      const { sheet } = compiled();
      return sheet && declarationAt(sheet, sheetDrift, position);
    },
    declared: (declaration) => declaredIn(compiled().sheet, sheetDrift, declaration),
    registersAt: (error) => {
      const { sheet } = compiled();
      return sheet ? registersAt(sheet, sheetDrift, error) : [];
    },
    toCurrent: (position) => issueDrift.toText(position),
  } satisfies Partial<Compiler>;
}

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
  /** Whether the text does not have all edits of the map yet. */
  readonly hasPending: boolean;
}

/** Before the first answer. */
export const UNREAD: Compiled = {
  progress: "reading",
  sheet: undefined,
  issues: [],
  revision: -1,
  hasPending: false,
};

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
  /** Where a declaration of `sheet` is in the current text, unless an edit removed it. */
  readonly declared: (declaration: Declaration) => Declared | undefined;
  /**
   * Changes the text as one step of undo, together with its map. The library prepares the edits for
   * the text of that moment. If the text changes meanwhile, it prepares them again. The function
   * that it gives back drops the edits, or gives `false` if they have ended already.
   */
  readonly change: (edits: readonly MapEdit[], settle: Settle) => () => boolean;
  /** Drops the newest edits that the text does not have yet. Gives `false` if there are none. */
  readonly dropLast: () => boolean;
  /** Ends when the text has all edits that `change` got until now, but for the dropped ones. */
  readonly changed: Effect.Effect<void, EditRefused>;
}

function limitFor(length: number) {
  return Duration.sum(BASE_LIMIT, Duration.times(LIMIT_PER_CHARACTER, length));
}

function declaredIn(sheet: Sheet | undefined, drift: Drift, { node, field }: Declaration) {
  if (!sheet) return undefined;
  const isField = field >= 0;
  const own = drift.spanInText(isField ? sheet.fieldSpan(node, field) : sheet.span(node));
  const type = drift.spanInText(isField ? sheet.fieldTypeSpan(node, field) : sheet.typeSpan(node));
  const user = drift.spanInText(sheet.span(node));
  if (!own || !type || !user) return undefined;
  const place = { node, field };
  return { own, type, user, name: sheet.nameOf(place), around: sheet.around(place) };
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
  document: Editable,
  listener: (compiled: Compiled) => void,
) {
  const work = Latch.makeUnsafe(true);
  const sheetDrift = new Drift(document.text().length);
  const issueDrift = new Drift(document.text().length);
  let compiled = UNREAD;
  let hasMap = false;
  let failures = 0;
  let patience = 1;
  /** The edits since the last request to the Worker in use, or `undefined` before the first one. */
  let unsent: Change[] | undefined;
  const queue = new EditQueue(() => {
    if (compiled.hasPending === queue.isEmpty) show({ hasPending: !queue.isEmpty });
  });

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
      // A blank text has a map too, but that one is no reason to hide a later one.
      hasMap = issues.length === 0 && columns.kind.length > 0;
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
    const settle = queue.take(id);
    if (!settle) return;
    const isDone = document.edit(answer.changes ?? []);
    if (isDone) receive(answer, now());
    settle(isDone ? { how: "done" } : { how: "refused", reason: "Read only" });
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
        ...(unsent && unsent.length <= MOST_CHANGES
          ? { changes: unsent }
          : { text: document.text() }),
        partial: !hasMap,
        ...(change && { edits: change.pending.edits }),
      };
      unsent = [];
      const answer = yield* ask(request, Duration.times(limitFor(read.length), patience));
      failures = 0;
      // After another edit of the text, the loop prepares the same edits again.
      const isCurrent = read.revision === now().revision;
      if ("refused" in answer) {
        if (change && isCurrent) queue.end(change.id, { how: "refused", reason: answer.refused });
      } else if (!change) receive(answer, read);
      else if (isCurrent) changeText(change.id, answer);
      if (compiled.progress === "ready" && queue.isEmpty) work.closeUnsafe();
    }
  });

  yield* followText(document, (update) => {
    sheetDrift.add(update);
    issueDrift.add(update);
    unsent = unsent?.concat(update.changes);
    queue.follow(update.changes);
    resume();
  });
  yield* restart(Effect.andThen(work.await, Effect.scoped(useWorker)), refuse);

  return {
    compiled: () => compiled,
    retry: resume,
    ...placesOf({ compiled: () => compiled, sheetDrift, issueDrift }),
    change: (edits, settle) => {
      const id = queue.add({ edits, settle });
      failures = 0;
      work.openUnsafe();
      return () => queue.end(id, { how: "dropped" });
    },
    dropLast: () => queue.dropLast(),
    changed: queue.ended,
  } satisfies Compiler;
});
