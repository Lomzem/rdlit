import { Effect, Exit, Scope } from "effect";
import { Connection, permissionOf } from "./connection.ts";
import { Cancelled, NoBase } from "./errors.ts";
import { folders } from "./folders.ts";
import { Committed, ObjectId, Part, Versions, type Commit, type Version } from "./protocol.ts";
import type { Base, Conversion } from "./text.ts";

/** A committed text. `git show <commit>:<path>` gives the same bytes, with the byte order mark. */
export interface CommittedBase extends Base {
  readonly version: Version;
  readonly commit: Commit;
  readonly conversions: readonly Conversion[];
  /**
   * `git replace` changed the commit, a tree or the text. Git shows the original if the settings of
   * the user turn replacements off, which the browser cannot see.
   */
  readonly replaced: boolean;
  /** For `isCurrent` only. */
  readonly named: unknown;
}

export interface HistoryPart {
  /** The newest first. A part takes at most about 200 ms, so it can also be empty. */
  readonly commits: readonly Commit[];
  /**
   * The next part, or undefined at the end of the history. It fails with `changed` if git changed
   * the history itself, for example with `git replace`. Then start again with the first part.
   */
  readonly more: Effect.Effect<HistoryPart, NoBase> | undefined;
}

/** The repository around the open file. Each answer comes from the disk as it is then. */
export interface Repository {
  /** The name of the folder that the user granted. */
  readonly name: string;
  /**
   * - `granted`: each request works.
   * - `prompt`: each request fails with `permission-prompt` until `allow` succeeds.
   * - `denied`: each request fails with `permission-denied`. Only the browser settings help.
   */
  readonly permission: Effect.Effect<PermissionState>;
  /** Asks the user for access. Call it in a click. */
  readonly allow: Effect.Effect<void, NoBase>;
  readonly versions: Effect.Effect<Versions, NoBase>;
  readonly read: (version: Version) => Effect.Effect<CommittedBase, NoBase>;
  /** The commits up to a version that changed the file. */
  readonly history: (version: Version) => Effect.Effect<HistoryPart, NoBase>;
  /** Whether the version still names what it named at the read. Cheap enough for each focus. */
  readonly isCurrent: (base: CommittedBase) => Effect.Effect<boolean, NoBase>;
}

export const HEAD: Version = { ref: "HEAD" };

const GONE = new Set(["unknown-version", "no-commits"]);

function historyAfter(
  connection: Connection,
  version: Version,
  after?: { readonly key: string; readonly skip: number },
): Effect.Effect<HistoryPart, NoBase> {
  return Effect.map(
    connection.ask({ kind: "history", version, after }, Part),
    ({ start, key, commits, ended }) => ({
      commits,
      more: ended
        ? undefined
        : historyAfter(
            connection,
            { commit: start },
            { key, skip: (after?.skip ?? 0) + commits.length },
          ),
    }),
  );
}

function allow(folder: FileSystemDirectoryHandle) {
  return Effect.tryPromise({
    try: async () => (await folder.requestPermission?.({ mode: "read" })) ?? "granted",
    catch: () => new NoBase({ reason: "permission-prompt" }),
  }).pipe(
    Effect.flatMap((state) =>
      state === "granted"
        ? Effect.void
        : Effect.fail(new NoBase({ reason: `permission-${state}` })),
    ),
  );
}

const open = Effect.fnUntraced(function* (
  folder: FileSystemDirectoryHandle,
  file: FileSystemFileHandle,
) {
  const connection = yield* Effect.acquireRelease(
    Effect.sync(() => new Connection(folder, file)),
    (opened) => Effect.sync(() => opened.close()),
  );
  return {
    name: folder.name,
    permission: permissionOf(folder),
    allow: allow(folder),
    versions: connection.ask({ kind: "versions" }, Versions),
    read: (version) =>
      Effect.map(connection.ask({ kind: "read", version }, Committed), (read) => ({
        ...read,
        version,
      })),
    history: (version) => historyAfter(connection, version),
    isCurrent: ({ version, named }) =>
      "commit" in version
        ? Effect.succeed(true)
        : connection.ask({ kind: "resolve", version }, ObjectId).pipe(
            Effect.map((now) => now === named),
            Effect.catchIf(
              ({ reason }) => GONE.has(reason),
              () => Effect.succeed(false),
            ),
          ),
  } satisfies Repository;
});

/** Whether this browser can open a folder. */
export const canChooseRepository = "showDirectoryPicker" in globalThis;

const pick = (file: FileSystemFileHandle) =>
  Effect.tryPromise({
    try: () => showDirectoryPicker({ mode: "read", startIn: file }),
    catch: (cause) =>
      cause instanceof DOMException && cause.name === "AbortError"
        ? new Cancelled()
        : new NoBase({ reason: "permission-denied" }),
  });

/**
 * Lets the user choose the folder of the repository that holds the open file, or a folder above.
 * Call it in a click. It remembers a folder only if it can read the repository. The repository
 * works until the scope closes.
 */
export const chooseRepository = Effect.fnUntraced(function* (
  file: FileSystemFileHandle,
): Effect.fn.Return<Repository, NoBase | Cancelled, Scope.Scope> {
  if (!canChooseRepository) return yield* new NoBase({ reason: "unsupported-browser" });
  const folder = yield* pick(file);
  // The Worker of a refused folder ends now, and not with the scope of the caller.
  const own = yield* Scope.fork(yield* Effect.scope);
  return yield* open(folder, file).pipe(
    Effect.tap(({ versions }) => versions),
    Effect.tap(() => folders.keep(folder)),
    Scope.provide(own),
    Effect.onExit((exit) => (Exit.isFailure(exit) ? Scope.close(own, exit) : Effect.void)),
  );
});

/**
 * The repository from an earlier visit, or undefined if no folder of that time holds the file.
 * Look at its `permission` first: the browser can want one click on `allow`.
 */
export const knownRepository = Effect.fnUntraced(function* (
  file: FileSystemFileHandle,
): Effect.fn.Return<Repository | undefined, never, Scope.Scope> {
  for (const folder of yield* folders.all) {
    const path = yield* Effect.orElseSucceed(
      Effect.tryPromise(() => folder.resolve(file)),
      () => null,
    );
    if (path !== null) return yield* open(folder, file);
  }
  return undefined;
});
