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
  holdClosed,
  holdNow,
  joinChannel,
  markOpen,
  writerLock,
  type Channel,
  type Lock,
  type Message,
} from "./tabs.ts";

type FileIdentity = Pick<FileState, "name" | "handle" | "base">;

/** The documents of a file, the last opened one first. */
export const findKnown = Effect.fnUntraced(function* (
  connection: Connection,
  { name, handle, base }: FileIdentity,
) {
  if (handle) return yield* connection.use((database) => findByHandle(database, handle));
  if (base === undefined) return [];
  const id = yield* connection.use((database) => findByVersion(database, name, base.hash));
  return id === undefined ? [] : [id];
});

/**
 * The other documents of a file, which lose it to this one. They stay closed until the scope ends,
 * so the scope must cover the store that takes the file from them.
 */
export const claimFile = Effect.fnUntraced(function* (
  connection: Connection,
  id: DocumentId,
  file: FileIdentity,
) {
  const displaced = (yield* findKnown(connection, file)).filter((other) => other !== id);
  for (const other of displaced) if (!(yield* holdClosed(other))) yield* new InUse();
  return displaced;
});

export interface Attached {
  readonly id: DocumentId;
  readonly channel: Channel;
  readonly loaded: Loaded;
  /** Missing when another tab writes the document. */
  readonly lock: Lock | undefined;
  /** How often storage was lost before this tab read the document. */
  readonly losses: number;
}

/** Closes at once what `attach` opened if it fails. */
function allOrNothing<A, E>(attach: Effect.Effect<A, E, Scope.Scope>) {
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
      const { losses } = connection;
      yield* markOpen(id);
      const channel = yield* joinChannel(id, inbox);
      const lock = yield* holdNow(writerLock(id));
      const loaded = yield* connection.use((database) => load(database, id));
      if (loaded === undefined) return yield* new NotFound();
      return { id, channel, loaded, lock, losses } satisfies Attached;
    }),
  );
}
