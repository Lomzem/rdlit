import { Effect, type Scope } from "effect";
import { Connection } from "./database.ts";
import * as Disk from "./disk.ts";
import { LiveDocument, type Document } from "./document.ts";
import { InUse, NotFound, StorageError, type FileError, type StorageReason } from "./errors.ts";
import { historyOf } from "./history.ts";
import {
  DocumentId,
  erase,
  findByHandle,
  findByVersion,
  list,
  load,
  NOTHING_STORED,
  type FileState,
  type Summary,
} from "./journal.ts";
import { joinChannel, lockNow, queueForLock, writerLock, type QueuedLock } from "./tabs.ts";
import { textOf, type Text } from "./text.ts";

const IDENTIFYING = "rdlit:identify";
const IDENTIFY_LIMIT = "5 seconds";

/** A known document, a file on disk, or the name of a new document. */
export type Source = DocumentId | FileSystemFileHandle | File | { readonly newFile: string };
type DiskSource = FileSystemFileHandle | File;

const attachKnown = Effect.fnUntraced(function* (connection: Connection, id: DocumentId) {
  const channel = yield* joinChannel(id);
  const attach = Effect.gen(function* () {
    const lock = yield* lockNow(writerLock(id));
    const release = Effect.sync(() => lock?.release());
    const loaded = yield* connection
      .use((database) => load(database, id))
      .pipe(Effect.onError(() => release));
    if (loaded === undefined) {
      yield* release;
      return yield* new NotFound();
    }
    const document = new LiveDocument(id, loaded, connection, channel);
    if (lock) document.own(lock);
    return document;
  });
  const document = yield* Effect.acquireRelease(attach, (opened) => opened.close);
  yield* document.refresh;
  return document;
});

const attachNew = Effect.fnUntraced(function* (
  connection: Connection,
  file: FileState,
  text: Text,
) {
  const id = DocumentId.make(crypto.randomUUID());
  const channel = yield* joinChannel(id);
  const loaded = { history: historyOf(text), file, stored: NOTHING_STORED };
  const attach = Effect.sync(() => {
    const document = new LiveDocument(id, loaded, connection, channel);
    document.own();
    return document;
  });
  return yield* Effect.acquireRelease(attach, (opened) => opened.close);
});

const attachUnknown = Effect.fnUntraced(function* (connection: Connection, source: DiskSource) {
  const handle = source instanceof File ? undefined : source;
  const disk = yield* source instanceof File ? Disk.readText(source) : Disk.readHandle(source);
  const text = textOf(disk.content);
  const base = { hash: disk.hash, position: 0, text };
  return yield* attachNew(connection, { name: source.name, bom: disk.bom, handle, base }, text);
});

const find = Effect.fnUntraced(function* (connection: Connection, source: DiskSource) {
  if (!(source instanceof File)) return yield* connection.use((db) => findByHandle(db, source));
  const { hash } = yield* Disk.readText(source);
  return yield* connection.use((db) => findByVersion(db, source.name, hash));
});

/** The user always gets their file. Without storage it opens as a new document in memory. */
const attachFile = Effect.fnUntraced(function* (
  connection: Connection,
  source: DiskSource,
  identifying: QueuedLock,
) {
  const known = Effect.gen(function* () {
    yield* identifying.granted.pipe(
      Effect.timeoutOrElse({
        duration: IDENTIFY_LIMIT,
        orElse: () => Effect.fail(new StorageError({ reason: "blocked" })),
      }),
    );
    const id = yield* find(connection, source);
    if (id === undefined) return undefined;
    identifying.release();
    return yield* attachKnown(connection, id);
  });
  const { document, failure } = yield* known.pipe(
    Effect.map((found) => ({ document: found, failure: undefined })),
    Effect.catchTags({
      StorageError: ({ reason }) => Effect.succeed({ document: undefined, failure: reason }),
      NotFound: () => Effect.succeed({ document: undefined, failure: undefined }),
    }),
  );
  return { document: document ?? (yield* attachUnknown(connection, source)), failure };
});

interface Attached {
  readonly document: LiveDocument;
  readonly failure?: StorageReason | undefined;
}

const start = Effect.fnUntraced(function* <E>(
  attach: (connection: Connection) => Effect.Effect<Attached, E, Scope.Scope>,
) {
  let live: LiveDocument | undefined;
  const connection: Connection = yield* Effect.acquireRelease(
    Effect.sync(() => new Connection(() => live?.lose())),
    (opened) => Effect.sync(() => opened.close()),
  );
  const { document, failure } = yield* attach(connection);
  live = document;
  if (failure) document.fail(failure);
  else yield* Effect.ignore(document.flush);
  yield* Effect.forkScoped(document.keepStoring);
  yield* Effect.forkScoped(document.answerTabs);
  return document satisfies Document;
});

/**
 * Opens a document until the scope closes. A file that is already known continues with its edits
 * and its undo history. The first tab writes, and later tabs read along. Only a source that is a
 * document ID needs storage: any other source opens in memory without it.
 */
export function open(
  source: Source,
): Effect.Effect<Document, StorageError | FileError | NotFound, Scope.Scope> {
  if (typeof source === "string") {
    return start((connection) =>
      Effect.map(attachKnown(connection, source), (document) => ({ document })),
    );
  }
  if ("newFile" in source) {
    const file = { name: source.newFile, bom: false };
    return start((connection) =>
      Effect.map(attachNew(connection, file, textOf("")), (document) => ({ document })),
    );
  }
  // One tab at a time, so that two tabs cannot make two documents of one file.
  return Effect.acquireUseRelease(
    Effect.sync(() => queueForLock(IDENTIFYING)),
    (identifying) => start((connection) => attachFile(connection, source, identifying)),
    ({ release }) => Effect.sync(release),
  );
}

function once<A>(run: (database: IDBDatabase) => Effect.Effect<A, StorageError>) {
  return Effect.acquireUseRelease(
    Effect.sync(() => new Connection(() => undefined)),
    (connection) => connection.use((database) => run(database)),
    (connection) => Effect.sync(() => connection.close()),
  );
}

/** The stored documents, the last opened one first. */
export const recent: Effect.Effect<readonly Summary[], StorageError> = once(list);

/** Deletes a document that no tab has open for writing, with its history. */
export function remove(id: DocumentId): Effect.Effect<void, StorageError | InUse> {
  return Effect.acquireUseRelease(
    lockNow(writerLock(id)),
    Effect.fnUntraced(function* (lock) {
      if (lock) yield* once((database) => erase(database, id));
      else yield* new InUse();
    }),
    (lock) => Effect.sync(() => lock?.release()),
  );
}
