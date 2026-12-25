import { Effect, Exit, Fiber, Result, Scope } from "effect";
import * as base from "#features/base";

type Failure = base.NoBase | base.Cancelled;

/** The value, or the reason why there is none. */
export type Outcome<A> = { readonly value: A } | { readonly reason: base.Reason | "cancelled" };

async function outcome<A>(effect: Effect.Effect<A, Failure>): Promise<Outcome<A>> {
  const result = await Effect.runPromise(Effect.result(effect));
  if (Result.isSuccess(result)) return { value: result.success };
  const { failure } = result;
  return { reason: failure instanceof base.NoBase ? failure.reason : "cancelled" };
}

function calls(repository: base.Repository, close: () => Promise<void>) {
  return {
    close,
    name: repository.name,
    permission: () => Effect.runPromise(repository.permission),
    allow: () => outcome(repository.allow),
    versions: () => outcome(repository.versions),
    read: (version: base.Version = base.HEAD) => outcome(repository.read(version)),
    isCurrent: (read: base.CommittedBase) => outcome(repository.isCurrent(read)),
    history: (version: base.Version = base.HEAD, count = Infinity) =>
      outcome(commitsOf(repository.history(version), count)),
    /** Asks for the history, and gives a function that gives up. */
    startHistory: () => {
      const asked = Effect.runFork(repository.history(base.HEAD));
      return () => Effect.runPromise(Fiber.interrupt(asked));
    },
  };
}
export type Repository = ReturnType<typeof calls>;

const commitsOf = Effect.fnUntraced(function* (
  first: Effect.Effect<base.HistoryPart, base.NoBase>,
  count: number,
) {
  const commits: base.Commit[] = [];
  let next: typeof first | undefined = first;
  while (next && commits.length < count) {
    const part: base.HistoryPart = yield* next;
    commits.push(...part.commits);
    next = part.more;
  }
  return commits;
});

async function opened<A extends base.Repository | undefined>(
  open: Effect.Effect<A, Failure, Scope.Scope>,
) {
  const scope = Scope.makeUnsafe();
  const found = await outcome(Scope.provide(open, scope));
  const close = () => Effect.runPromise(Scope.close(scope, Exit.void));
  if ("value" in found && found.value) return calls(found.value, close);
  // The scope stays open, as the scope of a caller does.
  return "reason" in found ? found.reason : undefined;
}

async function fileAt(folder: FileSystemDirectoryHandle, path: string) {
  const names = path.split("/");
  let directory = folder;
  for (const name of names.slice(0, -1)) directory = await directory.getDirectoryHandle(name);
  return directory.getFileHandle(names.at(-1) ?? "");
}

export const harness = {
  base,
  outcome,
  fileAt,
  choose: async (file: FileSystemFileHandle) => opened(base.chooseRepository(file)),
  known: async (file: FileSystemFileHandle) => opened(base.knownRepository(file)),
};

declare global {
  var repositories: typeof harness;
  /** The folder that the test granted. It holds the repositories of the test. */
  var folder: FileSystemDirectoryHandle;
  var repository: Repository;
  var running: unknown[];
  var last: base.CommittedBase;
  /** Lets the page go on after it waits for another one. */
  var start: () => void;
  var giveUp: () => Promise<void>;
  /** The Worker of the feature. */
  var started: Worker;
  /** How many objects the Worker checked. */
  var checks: number;
}
