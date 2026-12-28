import { Data, Deferred, Duration, Effect, Latch, Queue } from "effect";
import type { Change, Editable, Update } from "#features/documents";
import type { Base } from "./bases.ts";
import { EditQueue, type EditRefused, type Settle } from "./edit-queue.ts";
import type { Declared, MapEdit, Revert } from "./edits.ts";
import { Findings, type Compiled, type Edition } from "./findings.ts";
import type { Answer, Question, Reading, Request } from "./reader.ts";
import type { Declaration, Span } from "./sheet.ts";

/** Each limit that ends doubles the next one, so a slow computer gets its answer in the end. */
const BASE_LIMIT = Duration.seconds(10);
const LIMIT_PER_CHARACTER = Duration.micros(10n);
const MOST_FAILURES = 3;
/** The Worker takes a whole text faster than more changes than this. */
const MOST_CHANGES = 1000;

export interface Compiler {
  readonly compiled: () => Compiled;
  readonly retry: () => void;
  /** Compares each map with these older texts from now on, and with no others. */
  readonly compareWith: (bases: readonly Base[]) => void;
  /** Asks what `question` gives at once, and not after the next pause. */
  readonly ask: () => void;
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
  readonly change: (edits: readonly (MapEdit | Revert)[], settle: Settle) => () => boolean;
  /** Drops the newest edits that the text does not have yet. Gives `false` if there are none. */
  readonly dropLast: () => boolean;
  /** Ends when the text has all edits that `change` got until now, but for the dropped ones. */
  readonly changed: Effect.Effect<void, EditRefused>;
}

function limitFor(length: number) {
  return Duration.sum(BASE_LIMIT, Duration.times(LIMIT_PER_CHARACTER, length));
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

/** What the Worker needs for the current text. */
function sent(document: Editable, changes: readonly Change[] | undefined) {
  return changes && changes.length <= MOST_CHANGES ? { changes } : { text: document.text() };
}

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

type LimitOf = (length?: number) => Duration.Duration;

/** Runs in the background. After each failure it starts again. */
function restart(run: Effect.Effect<never, WorkerFailed>, onfail: (failed: WorkerFailed) => void) {
  return run.pipe(
    Effect.catch((failed) => Effect.sync(() => onfail(failed))),
    Effect.forever,
    Effect.forkScoped,
  );
}

type Ask = Effect.Success<typeof startWorker>;

/** Asks for the next older text to compare with, or else what the page wants to know. */
const readMore = Effect.fnUntraced(function* (
  ask: Ask,
  findings: Findings,
  { question, limitOf }: { readonly question: Question | undefined; readonly limitOf: LimitOf },
) {
  const base = findings.bases.ask();
  if (base) {
    const answer = yield* ask({ ...base, ...findings.known }, limitOf(base.text.length));
    if ("base" in answer) findings.receiveBase(answer);
    return;
  }
  const asked = findings.missing(question);
  if (!asked) return;
  const answer = yield* ask(findings.ask(asked), limitOf());
  if ("fact" in answer) findings.receiveFact(answer);
});

function wait(work: Latch.Latch, pause: number | undefined) {
  if (pause === 0) return Effect.void;
  return pause === undefined ? work.await : Effect.timeoutOption(work.await, pause);
}

/**
 * Keeps the map of a document up to date in a Worker, until the scope closes. Only one text is in
 * work at a time, and the next one is always the newest. So answers come in the order of the
 * revisions, and an old one never replaces a newer one. While `question` gives
 * one, the compiler also keeps its answer up to date.
 */
export const startCompiler = Effect.fnUntraced(function* (
  document: Editable,
  listener: (compiled: Compiled) => void,
  question: () => Question | undefined = () => undefined,
) {
  const work = Latch.makeUnsafe(true);
  const findings = new Findings(document.text().length, listener);
  const { bases } = findings;
  let failures = 0;
  let patience = 1;
  /** The edits since the last request to the Worker in use, or `undefined` before the first one. */
  let unsent: Change[] | undefined;
  /** Whether the text or an edit waits for an answer, and not only an older text. */
  let needsText = true;
  const queue = new EditQueue(() => findings.setPending(!queue.isEmpty));

  function askText() {
    needsText = true;
    failures = 0;
    work.openUnsafe();
  }

  function resume() {
    askText();
    findings.setProgress("reading");
  }

  const now = () => ({ revision: document.view().revision, length: document.length() });
  const isCurrent = ({ revision }: Edition) => revision === now().revision;

  /** The text and its map change together, unless the user dropped the edits. */
  function changeText(id: number, answer: Reading) {
    const settle = queue.take(id);
    if (!settle) return;
    const { changes = [], assignments = 0 } = answer;
    const isDone = document.edit(changes);
    if (isDone) findings.receive(answer, now(), true);
    settle(isDone ? { how: "done", assignments } : { how: "refused", reason: "Read only" });
  }

  function refuse({ reason }: WorkerFailed) {
    if (reason === "timeout") patience *= 2;
    if (findings.failBase() || findings.failFact()) return;
    failures += 1;
    if (failures < MOST_FAILURES) return;
    // If the page has the answer for the text, the edit is to blame. Older texts can still wait.
    const isEdit = findings.compiled.progress === "ready" && !queue.isEmpty;
    if (!isEdit) findings.setProgress("stopped");
    if (isEdit && !bases.isEmpty) failures = 0;
    else work.closeUnsafe();
    queue.refuseAll("Compiler stopped");
  }

  const limitOf = (length = now().length) => Duration.times(limitFor(length), patience);

  const readText = Effect.fnUntraced(function* (ask: Ask) {
    const read = now();
    const change = queue.first;
    const text = { ...sent(document, unsent), ...findings.nextMap() };
    const request = change ? { ...text, edits: change.pending.edits } : text;
    unsent = [];
    const answer = yield* ask(request, limitOf(read.length));
    failures = 0;
    if ("base" in answer || "fact" in answer) return;
    // After another edit of the text, the loop prepares the same edits again.
    if ("refused" in answer) {
      if (change && isCurrent(read))
        queue.end(change.id, { how: "refused", reason: answer.refused });
    } else if (!change) findings.receive(answer, read, isCurrent(read));
    else if (isCurrent(read)) changeText(change.id, answer);
  });

  const useWorker = Effect.gen(function* () {
    const ask = yield* startWorker;
    unsent = undefined;
    findings.restart();
    needsText = true;
    for (;;) {
      const pause = !needsText && bases.isEmpty ? findings.pauseFor(question()) : undefined;
      yield* wait(work, pause);
      yield* needsText ? readText(ask) : readMore(ask, findings, { question: question(), limitOf });
      if (findings.isRead && queue.isEmpty) needsText = false;
      if (!needsText && bases.isEmpty) work.closeUnsafe();
    }
  });

  yield* followText(document, (update) => {
    findings.follow(update);
    unsent = unsent?.concat(update.changes);
    queue.follow(update.changes);
    resume();
  });
  yield* restart(Effect.andThen(work.await, Effect.scoped(useWorker)), refuse);

  return {
    compiled: () => findings.compiled,
    retry: resume,
    ...findings.places,
    change: (edits, settle) => {
      const id = queue.add({ edits, settle });
      askText();
      return () => queue.end(id, { how: "dropped" });
    },
    dropLast: () => queue.dropLast(),
    changed: queue.ended,
    compareWith: (wanted) => {
      findings.compareWith(wanted);
      if (!bases.isEmpty && findings.compiled.progress !== "stopped") work.openUnsafe();
    },
    ask: () => {
      if (findings.want(question())) work.openUnsafe();
    },
  } satisfies Compiler;
});
