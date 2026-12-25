import { Effect, Exit, Scope, type Queue } from "effect";
import type { Connection } from "./database.ts";
import { InUse, NotFound } from "./errors.ts";
import {
  findByHandle,
  findByVersion,
  load,
  type DocumentId,
  type FileState,
  type Loaded,
} from "./journal.ts";
import {
  joinChannel,
  lockClosed,
  lockNow,
  markOpen,
  writerLock,
  type Channel,
  type Lock,
  type Message,
} from "./tabs.ts";

type Identity = Pick<FileState, "name" | "handle" | "base">;

/** The documents of a file, the last opened one first. */
export const findKnown = Effect.fnUntraced(function* (
  connection: Connection,
  { name, handle, base }: Identity,
) {
  if (handle) return yield* connection.use((database) => findByHandle(database, handle));
  if (base === undefined) return [];
  const id = yield* connection.use((database) => findByVersion(database, name, base.hash));
  return id === undefined ? [] : [id];
});

/** Other documents that have the file. They stay locked until the file has its new document. */
export interface Claim extends Lock {
  readonly displaced: readonly DocumentId[];
}

/** The claim to a file that no other document has. */
export const UNCLAIMED: Claim = { displaced: [], release: () => undefined };

/** One file has one document, so a document takes a file only from closed ones. */
export const claimFile = Effect.fnUntraced(function* (
  connection: Connection,
  id: DocumentId,
  file: Identity,
) {
  const displaced = (yield* findKnown(connection, file)).filter((other) => other !== id);
  const locks: Lock[] = [];
  const release = () => {
    for (const lock of locks) lock.release();
  };
  const lockAll = Effect.gen(function* () {
    for (const other of displaced) {
      const lock = yield* lockClosed(other);
      if (lock === undefined) return yield* new InUse();
      locks.push(lock);
    }
    return { displaced, release } satisfies Claim;
  });
  return yield* lockAll.pipe(Effect.onError(() => Effect.sync(release)));
}, Effect.uninterruptible);

export interface Attached {
  readonly id: DocumentId;
  readonly channel: Channel;
  readonly loaded: Loaded;
  /** Missing when another tab writes the document. */
  readonly lock: Lock | undefined;
}

/** Closes at once what `attach` opened if it fails. */
export function allOrNothing<A, E>(attach: Effect.Effect<A, E, Scope.Scope>) {
  return Effect.gen(function* () {
    const scope = yield* Scope.fork(yield* Effect.scope);
    return yield* attach.pipe(
      Scope.provide(scope),
      Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
    );
  });
}

export function attachKnown(connection: Connection, id: DocumentId, inbox: Queue.Queue<Message>) {
  return allOrNothing(
    Effect.gen(function* () {
      yield* markOpen(id);
      const channel = yield* joinChannel(id, inbox);
      const lock = yield* Effect.acquireRelease(lockNow(writerLock(id)), (mine) =>
        Effect.sync(() => mine?.release()),
      );
      const loaded = yield* connection.use((database) => load(database, id));
      if (loaded === undefined) return yield* new NotFound();
      return { id, channel, loaded, lock } satisfies Attached;
    }),
  );
}
