import { Effect, Exit, Queue, Result, Scope } from "effect";
import { Connection } from "./database.ts";
import * as Disk from "./disk.ts";
import { LiveDocument, type Document } from "./document.ts";
import { InUse, FileError, NotFound, type StorageError } from "./errors.ts";
import { historyOf } from "./history.ts";
import { attachKnown, findKnown, type Attached } from "./identity.ts";
import {
  DocumentId,
  erase,
  list,
  NOTHING_STORED,
  type FileState,
  type Summary,
} from "./journal.ts";
import { identifying, joinChannel, lockClosed, markOpen, type Message } from "./tabs.ts";
import { textOf, type Text } from "./text.ts";

/** A known document, a file on disk, or the name of a new document. */
export type Source = DocumentId | FileSystemFileHandle | File | { readonly newFile: string };
type DiskSource = FileSystemFileHandle | File;

interface Links {
  readonly connection: Connection;
  readonly inbox: Queue.Queue<Message>;
  /** Closes after the document. */
  readonly scope: Scope.Scope;
}

interface Opened {
  readonly document: LiveDocument;
  readonly begin: Effect.Effect<void, StorageError>;
}

const openLive = Effect.fnUntraced(function* (
  { connection, inbox, scope }: Links,
  attached: Attached,
) {
  const document = yield* Effect.acquireRelease(
    Effect.sync(() => new LiveDocument(attached, connection, inbox, scope)),
    (opened) => opened.close,
  );
  if (attached.lock) document.own(attached.lock);
  return document;
});

function attach({ connection, inbox, scope }: Links, id: DocumentId) {
  return Scope.provide(attachKnown(connection, id, inbox), scope);
}

const openAttached = Effect.fnUntraced(function* (links: Links, attached: Attached) {
  const document = yield* openLive(links, attached);
  yield* document.refresh;
  return { document, begin: document.flush } satisfies Opened;
});

const openNew = Effect.fnUntraced(function* (links: Links, file: FileState, text: Text) {
  const id = DocumentId.make(crypto.randomUUID());
  const channel = yield* Effect.ignore(markOpen(id)).pipe(
    Effect.andThen(joinChannel(id, links.inbox)),
    Scope.provide(links.scope),
  );
  const loaded = { history: historyOf(text), file, stored: NOTHING_STORED };
  const document = yield* openLive(links, { id, channel, loaded, lock: undefined });
  document.own();
  return document;
});

const openCopy = Effect.fnUntraced(function* (links: Links, source: DiskSource) {
  const disk = yield* source instanceof File ? Disk.readText(source) : Disk.readHandle(source);
  const handle = source instanceof File ? undefined : source;
  const text = textOf(disk.content);
  const base = { hash: disk.hash, position: 0, text };
  const document = yield* openNew(links, { name: source.name, bom: disk.bom, handle, base }, text);
  document.identifyLater();
  return document;
});

const describe = Effect.fnUntraced(function* (source: DiskSource) {
  const { name } = source;
  if (!(source instanceof File)) return { name, handle: source };
  const { content, hash } = yield* Disk.readText(source);
  return { name, base: { hash, position: 0, text: textOf(content) } };
});

/** The user always gets their file. Without storage it opens as a new document in memory. */
const openFile = Effect.fnUntraced(function* (
  links: Links,
  source: DiskSource,
  identity: Scope.Closeable,
) {
  const known = Effect.gen(function* () {
    yield* Scope.provide(identifying, identity);
    const [id] = yield* findKnown(links.connection, yield* describe(source));
    if (id === undefined) return undefined;
    // No other document can take the file of an open one, so other tabs can go on.
    const attached = yield* attach(links, id);
    yield* Scope.close(identity, Exit.void);
    return yield* openAttached(links, attached);
  });
  const opened = yield* Effect.result(known);
  if (Result.isSuccess(opened)) {
    if (opened.success) return opened.success;
    const document = yield* openCopy(links, source);
    return { document, begin: document.introduce } satisfies Opened;
  }
  const { failure } = opened;
  if (failure instanceof FileError) return yield* failure;
  const document = yield* openCopy(links, source);
  return {
    document,
    begin:
      failure instanceof NotFound
        ? document.flush
        : Effect.sync(() => document.fail(failure.reason)),
  } satisfies Opened;
});

const start = Effect.fnUntraced(function* <E>(
  openWith: (links: Links) => Effect.Effect<Opened, E, Scope.Scope>,
) {
  let live: LiveDocument | undefined;
  const connection: Connection = yield* Effect.acquireRelease(
    Effect.sync(() => new Connection(() => live?.lose())),
    (opened) => Effect.sync(() => opened.close()),
  );
  const inbox = yield* Queue.unbounded<Message>();
  const scope = yield* Scope.fork(yield* Effect.scope);
  const { document, begin } = yield* openWith({ connection, inbox, scope }).pipe(
    Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
  );
  live = document;
  yield* Effect.ignore(begin);
  yield* Effect.forkScoped(document.keepStoring);
  yield* Effect.forkScoped(document.answerTabs);
  yield* Effect.forkScoped(document.followWriter);
  yield* Effect.forkScoped(document.watchWriter);
  yield* Effect.addFinalizer(() => Effect.sync(() => document.stop()));
  return document satisfies Document;
});

/**
 * Opens a document until the scope closes. A file that is already known continues with its edits
 * and its undo history. The first tab writes, and later tabs read along. Only a source that is a
 * document ID needs storage: any other source opens in memory without it. Closing the scope cannot
 * report edits that storage refuses, so call `flush` before.
 */
export function open(
  source: Source,
): Effect.Effect<Document, StorageError | FileError | NotFound, Scope.Scope> {
  if (typeof source === "string") {
    return start((links) =>
      Effect.flatMap(attach(links, source), (attached) => openAttached(links, attached)),
    );
  }
  if ("newFile" in source) {
    const file = { name: source.newFile, bom: false };
    return start((links) =>
      Effect.map(openNew(links, file, textOf("")), (document) => ({
        document,
        begin: document.introduce,
      })),
    );
  }
  return Effect.acquireUseRelease(
    Scope.make(),
    (identity) => start((links) => openFile(links, source, identity)),
    (identity, exit) => Scope.close(identity, exit),
  );
}

function once<A>(run: (database: IDBDatabase) => Effect.Effect<A, StorageError>) {
  return Effect.acquireUseRelease(
    Effect.sync(() => new Connection(() => undefined)),
    (connection) => connection.use((database) => run(database)),
    (connection) => Effect.sync(() => connection.close()),
  );
}

/**
 * The stored documents, the last opened one first. A document that lost its file comes right after
 * the one that took it.
 */
export const recent: Effect.Effect<readonly Summary[], StorageError> = once(list);

/** Deletes a document that no tab has open, with its history. */
export function remove(id: DocumentId): Effect.Effect<void, StorageError | InUse> {
  return Effect.acquireUseRelease(
    lockClosed(id),
    Effect.fnUntraced(function* (lock) {
      if (lock) yield* once((database) => erase(database, id));
      else yield* new InUse();
    }),
    (lock) => Effect.sync(() => lock?.release()),
  );
}
