import { Effect, Exit, Queue, Result, Scope } from "effect";
import { Connection } from "./database.ts";
import * as Disk from "./disk.ts";
import { LiveDocument, type Document, type Links } from "./document.ts";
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
import { FRESH, KNOWN, NEW, type Identity } from "./keeper.ts";
import {
  identifying,
  joinChannel,
  joinEveryone,
  lockClosed,
  markOpen,
  type Message,
} from "./tabs.ts";
import { textOf, type Text } from "./text.ts";

/** A known document, a file on disk, or the name of a new document. */
export type Source = DocumentId | FileSystemFileHandle | File | { readonly newFile: string };
type DiskSource = FileSystemFileHandle | File;

interface Opened {
  readonly document: LiveDocument;
  readonly begin: Effect.Effect<void, StorageError>;
}

function live(links: Links, attached: Attached, identity: Identity | undefined) {
  return Effect.acquireRelease(
    Effect.sync(() => new LiveDocument(attached, identity, links)),
    (opened) => opened.close,
  );
}

/** A tab without the lock of the document reads along. */
const openKnown = Effect.fnUntraced(function* (links: Links, id: DocumentId) {
  const { connection, inbox, scope } = links;
  const attached = yield* Scope.provide(attachKnown(connection, id, inbox), scope);
  const document = yield* live(links, attached, attached.lock && KNOWN);
  return { document, begin: Effect.andThen(document.refresh, document.flush) } satisfies Opened;
});

const openNew = Effect.fnUntraced(function* (
  links: Links,
  file: Omit<FileState, "version">,
  text: Text,
  identity: Identity,
) {
  const id = DocumentId.make(crypto.randomUUID());
  const channel = yield* Effect.ignore(markOpen(id)).pipe(
    Effect.andThen(joinChannel(id, links.inbox)),
    Scope.provide(links.scope),
  );
  const loaded = {
    history: historyOf(text),
    file: { ...file, version: 0 },
    stored: NOTHING_STORED,
  };
  return yield* live(links, { id, channel, loaded, lock: undefined }, identity);
});

const openCopy = Effect.fnUntraced(function* (
  links: Links,
  source: DiskSource,
  identity: Identity,
) {
  const disk = yield* source instanceof File ? Disk.readText(source) : Disk.readHandle(source);
  const handle = source instanceof File ? undefined : source;
  const text = textOf(disk.content);
  const base = { hash: disk.hash, position: 0, text };
  return yield* openNew(links, { name: source.name, bom: disk.bom, handle, base }, text, identity);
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
  const stored = Effect.gen(function* () {
    yield* Scope.provide(identifying, identity);
    const [id] = yield* findKnown(links.connection, yield* describe(source));
    if (id === undefined) {
      const document = yield* openCopy(links, source, NEW);
      return { document, begin: document.flush } satisfies Opened;
    }
    const known = yield* openKnown(links, id);
    // No other document can take the file of an open one, so other tabs can go on.
    yield* Scope.close(identity, Exit.void);
    return known;
  });
  const opened = yield* Effect.result(stored);
  if (Result.isSuccess(opened)) return opened.success;
  yield* Scope.close(identity, Exit.void);
  const { failure } = opened;
  if (failure instanceof FileError) return yield* failure;
  const document = yield* openCopy(links, source, FRESH);
  const isLost = failure instanceof NotFound || failure.reason === "damaged";
  const begin = isLost ? document.flush : Effect.sync(() => document.fail(failure.reason));
  return { document, begin } satisfies Opened;
});

const start = Effect.fnUntraced(function* <E>(
  openWith: (links: Links) => Effect.Effect<Opened, E, Scope.Scope>,
) {
  let current: LiveDocument | undefined;
  const connection: Connection = yield* Effect.acquireRelease(
    Effect.sync(() => new Connection(() => current?.lose())),
    (opened) => Effect.sync(() => opened.close()),
  );
  const inbox = yield* Queue.unbounded<Message>();
  const scope = yield* Scope.fork(yield* Effect.scope);
  yield* joinEveryone(inbox);
  const { document, begin } = yield* openWith({ connection, inbox, scope }).pipe(
    Effect.onError((cause) => Scope.close(scope, Exit.failCause(cause))),
  );
  current = document;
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
    return start((links) => openKnown(links, source));
  }
  if ("newFile" in source) {
    const file = { name: source.newFile, bom: false };
    return start((links) =>
      Effect.map(openNew(links, file, textOf(""), NEW), (document) => ({
        document,
        begin: document.flush,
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
