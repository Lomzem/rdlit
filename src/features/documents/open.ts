import { Effect, type Scope } from "effect";
import { Connection } from "./database.ts";
import * as Disk from "./disk.ts";
import { LiveDocument, type Document } from "./document.ts";
import { InUse, NotFound, type FileError, type StorageError } from "./errors.ts";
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
  type Loaded,
  type Summary,
} from "./journal.ts";
import { joinChannel, lockNow, queueForLock, writerLock, type Channel } from "./tabs.ts";
import { textOf, type Text } from "./text.ts";

const IDENTIFYING = "rdlit:identify";

/** A known document, a file on disk, or the name of a new document. */
export type Source = DocumentId | FileSystemFileHandle | File | { readonly newFile: string };

interface Resolved {
  readonly id: DocumentId;
  readonly fresh?: Loaded;
}

function fresh(file: FileState, text: Text): Resolved {
  const id = DocumentId.make(crypto.randomUUID());
  return { id, fresh: { history: historyOf(text), file, stored: NOTHING_STORED } };
}

function freshFrom(
  { content, bom, hash }: Disk.DiskText,
  name: string,
  handle?: FileSystemFileHandle,
) {
  const text = textOf(content);
  return fresh({ name, bom, handle, base: { hash, position: 0, text } }, text);
}

const resolve = Effect.fnUntraced(function* (connection: Connection, source: Source) {
  if (typeof source === "string") return { id: source } satisfies Resolved;
  if ("newFile" in source) return fresh({ name: source.newFile, bom: false }, textOf(""));
  if (source instanceof File) {
    const disk = yield* Disk.readText(source);
    const id = yield* connection.use((db) => findByVersion(db, source.name, disk.hash));
    return id ? { id } : freshFrom(disk, source.name);
  }
  const id = yield* connection.use((db) => findByHandle(db, source));
  return id ? { id } : freshFrom(yield* Disk.readHandle(source), source.name, source);
});

const attach = Effect.fnUntraced(function* (
  connection: Connection,
  channel: Channel,
  { id, fresh: created }: Resolved,
) {
  const lock = yield* lockNow(writerLock(id));
  const loaded =
    created ??
    (yield* connection
      .use((db) => load(db, id))
      .pipe(Effect.onError(() => Effect.sync(() => lock?.release()))));
  if (loaded) return new LiveDocument(id, loaded, lock, connection, channel);
  lock?.release();
  return yield* new NotFound();
});

const begin = Effect.fnUntraced(function* (source: Source, identified: () => void) {
  const connection: Connection = yield* Effect.acquireRelease(
    Effect.sync(() => new Connection(() => live?.lose())),
    (opened) => Effect.sync(() => opened.close()),
  );
  let live: LiveDocument | undefined;
  const resolved = yield* resolve(connection, source);
  if (!resolved.fresh) identified();
  const channel = yield* joinChannel(resolved.id);
  const document = yield* Effect.acquireRelease(
    attach(connection, channel, resolved),
    (opened) => opened.close,
  );
  live = document;
  const { handle } = document.file;
  if (!resolved.fresh && handle && (yield* Disk.mayRead(handle))) yield* document.refresh;
  yield* Effect.ignore(document.flush);
  yield* Effect.forkScoped(document.keepStoring);
  yield* Effect.forkScoped(document.answerTabs);
  return document satisfies Document;
});

/** One tab at a time, so that two tabs cannot make two documents of one file. */
function identify(source: Source) {
  return Effect.acquireUseRelease(
    Effect.sync(() => queueForLock(IDENTIFYING)),
    ({ granted, release }) =>
      Effect.andThen(
        Effect.promise(() => granted),
        begin(source, release),
      ),
    ({ release }) => Effect.sync(release),
  );
}

/**
 * Opens a document until the scope closes. A file that is already known continues with its edits
 * and its undo history. The first tab writes, and later tabs read along.
 */
export function open(
  source: Source,
): Effect.Effect<Document, StorageError | FileError | NotFound, Scope.Scope> {
  return typeof source === "string" ? begin(source, () => undefined) : identify(source);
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
