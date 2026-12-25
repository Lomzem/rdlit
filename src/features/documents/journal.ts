import { Effect, Schema } from "effect";
import { answer, transact, type StoreName } from "./database.ts";
import { isSameFile } from "./disk.ts";
import { StorageError } from "./errors.ts";
import {
  chainOf,
  MAIN_FILE,
  replay,
  splicesOf,
  stacksOf,
  timelineOf,
  type Entry,
  type History,
  type Step,
} from "./history.ts";
import { textFrom, type Page, type Text } from "./text.ts";

const STEPS_IN_BLOCK = 1024;
/** Other documents open at a whole number of milliseconds. */
const JUST_BEFORE = 0.5;
const ALL: StoreName[] = ["documents", "files", "snapshots", "steps", "pages", "journal"];

export type DocumentId = typeof DocumentId.Type;
export const DocumentId = Schema.String.pipe(Schema.brand("DocumentId"));

const Handle = Schema.declare(
  (value): value is FileSystemFileHandle =>
    "FileSystemFileHandle" in globalThis && value instanceof FileSystemFileHandle,
);

const Rows = Schema.Array(Schema.Unknown);
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Pages = Schema.Array(Count);

const DocumentRow = Schema.Struct({
  id: DocumentId,
  main: Schema.Number,
  opened: Schema.Number,
});

const VersionRow = Schema.Struct({
  hash: Schema.String,
  position: Schema.Number,
  pages: Pages,
});

const FileRow = Schema.Struct({
  document: DocumentId,
  file: Schema.Number,
  version: Schema.Number,
  name: Schema.String,
  bom: Schema.Boolean,
  handle: Schema.optional(Handle),
  base: Schema.optional(VersionRow),
  writing: Schema.optional(VersionRow),
});

const SnapshotRow = Schema.Struct({
  document: DocumentId,
  seq: Count,
  /** With all steps counted, a lost one cannot go unnoticed. */
  steps: Count,
  done: Count,
  floor: Count,
  group: Schema.optional(Schema.String),
  files: Schema.Array(Schema.Struct({ file: Schema.Number, pages: Pages })),
});

const Splices = Schema.Array(
  Schema.Struct({
    file: Schema.Number,
    at: Schema.Number,
    removed: Schema.String,
    inserted: Schema.String,
  }),
);

const StepsRow = Schema.Struct({
  document: DocumentId,
  block: Schema.Number,
  steps: Schema.Array(
    Schema.Struct({ first: Schema.Number, last: Schema.Number, splices: Splices }),
  ),
});

const PageRow = Schema.Struct({ document: DocumentId, page: Schema.Number, text: Schema.String });

const JournalRow = Schema.Struct({
  document: DocumentId,
  seq: Schema.Number,
  entry: Schema.Union([
    Schema.Struct({
      act: Schema.Literal("edit"),
      group: Schema.optional(Schema.String),
      splices: Splices,
    }),
    Schema.Struct({ act: Schema.Literals(["undo", "redo"]) }),
  ]),
});

/** A text that the file on disk holds or held. */
export interface Version {
  readonly hash: string;
  readonly position: number;
  readonly text: Text;
}

export interface FileState {
  /** Grows with each change, so that a reading tab sees that something changed. */
  readonly version: number;
  readonly name: string;
  readonly bom: boolean;
  readonly handle?: FileSystemFileHandle | undefined;
  readonly base?: Version | undefined;
  /** The version that a save started to write. A crash can leave it on disk. */
  readonly writing?: Version | undefined;
}

/** What storage holds, so that the next transaction writes only the rest. */
export interface Stored {
  readonly seq: number;
  readonly pages: ReadonlyMap<Page, number>;
  readonly nextPage: number;
  readonly blocks: ReadonlyMap<number, readonly Step[]>;
}

export interface Loaded {
  readonly history: History;
  readonly file: FileState;
  readonly stored: Stored;
}

export interface Summary {
  readonly id: DocumentId;
  readonly name: string;
  readonly opened: Date;
}

export const NOTHING_STORED: Stored = { seq: 0, pages: new Map(), nextPage: 0, blocks: new Map() };

function everyRowOf(document: DocumentId) {
  return IDBKeyRange.bound([document], [document, []]);
}

function rowsAfter(document: DocumentId, seq: number) {
  return IDBKeyRange.bound([document, seq], [document, []], true);
}

const DAMAGED = new StorageError({ reason: "damaged" });

function read<S extends Schema.Constraint & { readonly DecodingServices: never }>(
  schema: S,
  value: unknown,
) {
  return Schema.decodeUnknownEffect(schema)(value).pipe(Effect.mapError(() => DAMAGED));
}

function entryOf({ seq, entry }: typeof JournalRow.Type): Entry {
  return { seq, ...entry };
}

const replayAll = Effect.fnUntraced(function* (history: History, entries: readonly Entry[]) {
  let current = history;
  for (const entry of entries) {
    const move = replay(current, entry);
    if (move === undefined) return yield* DAMAGED;
    current = move.history;
  }
  return current;
});

function blocksOf(steps: readonly Step[]) {
  return Map.groupBy(steps, ({ first }) => Math.floor(first / STEPS_IN_BLOCK));
}

export const load = Effect.fnUntraced(function* (database: IDBDatabase, id: DocumentId) {
  const every = everyRowOf(id);
  const rows = yield* transact(database, ALL, "readonly", (transaction) => {
    const from = (name: StoreName) => transaction.objectStore(name);
    return Promise.all([
      answer(from("files").get([id, MAIN_FILE])),
      answer(from("snapshots").get(id)),
      answer(from("steps").getAll(every)),
      answer(from("pages").getAll(every)),
      answer(from("journal").getAll(every)),
    ]);
  });
  if (rows[0] === undefined && rows[1] === undefined) return undefined;
  const file = yield* read(FileRow, rows[0]);
  const snapshot = yield* read(SnapshotRow, rows[1]);
  const stepRows = yield* read(Schema.Array(StepsRow), rows[2]);
  const pageRows = yield* read(Schema.Array(PageRow), rows[3]);
  const journal = yield* read(Schema.Array(JournalRow), rows[4]);

  const numbered = new Map(pageRows.map(({ page, text }) => [page, { text }]));
  const main = snapshot.files.find((entry) => entry.file === MAIN_FILE)?.pages;
  const needed = [main, file.base?.pages, file.writing?.pages].flatMap((pages) => pages ?? []);
  const count = stepRows.reduce((sum, { steps }) => sum + steps.length, 0);
  const { steps: total, done } = snapshot;
  if (!main || count !== total || done > total || needed.some((page) => !numbered.has(page))) {
    return yield* DAMAGED;
  }
  const textOfPages = (pages: readonly number[]) =>
    textFrom(pages.flatMap((page) => numbered.get(page) ?? []));
  const version = (row: typeof VersionRow.Type | undefined) =>
    row && { ...row, text: textOfPages(row.pages) };
  const blocks = new Map(
    stepRows.map(({ block, steps }) => [
      block,
      steps.map((step): Step => ({ ...step, splices: chainOf(step.splices) })),
    ]),
  );
  const steps = [...blocks.values()].flat();
  const history = yield* replayAll(
    {
      text: textOfPages(main),
      revision: snapshot.seq,
      floor: snapshot.floor,
      group: snapshot.group,
      ...stacksOf(steps, done),
    },
    journal.map(entryOf),
  );
  return {
    history,
    file: { ...file, base: version(file.base), writing: version(file.writing) },
    stored: {
      seq: snapshot.seq,
      pages: new Map(Array.from(numbered, ([number, page]) => [page, number])),
      nextPage: Math.max(-1, ...numbered.keys()) + 1,
      blocks,
    },
  } satisfies Loaded;
});

/** The entries after those in memory, or nothing when only a full load can show what changed. */
export const loadAfter = Effect.fnUntraced(function* (
  database: IDBDatabase,
  id: DocumentId,
  { history: { revision }, file }: Loaded,
) {
  const stores: StoreName[] = ["files", "snapshots", "journal"];
  const rows = yield* transact(database, stores, "readonly", (transaction) =>
    Promise.all([
      answer(transaction.objectStore("files").get([id, MAIN_FILE])),
      answer(transaction.objectStore("snapshots").get(id)),
      answer(transaction.objectStore("journal").getAll(rowsAfter(id, revision))),
    ]),
  );
  const row = yield* read(Schema.UndefinedOr(FileRow), rows[0]);
  const snapshot = yield* read(Schema.UndefinedOr(SnapshotRow), rows[1]);
  const journal = yield* read(Schema.Array(JournalRow), rows[2]);
  if (!snapshot || snapshot.seq > revision || row?.version !== file.version) return undefined;
  return journal.map(entryOf);
});

/** The clock keeps a document that storage lost from using a number again. */
export function versionAfter(version: number) {
  return Math.max(version + 1, Date.now());
}

export interface Unsaved {
  readonly id: DocumentId;
  readonly opened: number;
  readonly history: History;
  readonly file: FileState;
  readonly fileChanged: boolean;
  readonly entries: readonly Entry[];
  readonly compact: boolean;
  /** Documents that lose their file to this one. They follow it in the list. */
  readonly displaced: readonly DocumentId[];
}

function sameSteps(left: readonly Step[], right: readonly Step[] | undefined) {
  return left.length === right?.length && left.every((step, index) => step === right[index]);
}

/**
 * Writes the entries, or a snapshot that replaces the journal. Storage that lost the document gets
 * all of it again. Repeating a transaction whose result is unknown stores the same rows.
 */
export function store(database: IDBDatabase, unsaved: Unsaved, stored: Stored) {
  const { id, history, file, entries } = unsaved;
  return transact(database, ALL, "readwrite", async (transaction) => {
    const into = (name: StoreName) => transaction.objectStore(name);
    const known = (await answer(into("snapshots").count(id))) !== 0;
    const before = known ? stored : NOTHING_STORED;
    const compact = unsaved.compact || !known;

    const texts = [file.base?.text, file.writing?.text, ...(compact ? [history.text] : [])];
    const pages = new Map(before.pages);
    let { nextPage } = before;
    for (const page of texts.flatMap((text) => text?.pages ?? [])) {
      if (pages.has(page)) continue;
      pages.set(page, nextPage);
      into("pages").put({ document: id, page: nextPage, text: page.text });
      nextPage += 1;
    }
    const numbersOf = (text: Text) => text.pages.flatMap((page) => pages.get(page) ?? []);
    const versionRow = (version: Version | undefined) =>
      version && {
        hash: version.hash,
        position: version.position,
        pages: numbersOf(version.text),
      };

    for (const other of unsaved.displaced) {
      const document = await answer(into("documents").get(other));
      const row = await answer(into("files").get([other, MAIN_FILE]));
      if (!Schema.is(DocumentRow)(document) || !Schema.is(FileRow)(row)) continue;
      into("documents").put({ ...document, opened: unsaved.opened - JUST_BEFORE });
      const { handle: _handle, writing: _writing, ...rest } = row;
      into("files").put({ ...rest, version: versionAfter(row.version) });
    }
    if (unsaved.fileChanged || !known) {
      into("documents").put({ id, main: MAIN_FILE, opened: unsaved.opened });
      into("files").put({
        document: id,
        file: MAIN_FILE,
        version: file.version,
        name: file.name,
        bom: file.bom,
        ...(file.handle && { handle: file.handle }),
        ...(file.base && { base: versionRow(file.base) }),
        ...(file.writing && { writing: versionRow(file.writing) }),
      });
    }
    if (!compact) {
      for (const { seq, ...entry } of entries) into("journal").put({ document: id, seq, entry });
      return { ...before, pages, nextPage };
    }

    const used = new Set(texts.flatMap((text) => text?.pages ?? []));
    for (const [page, number] of pages) {
      if (used.has(page)) continue;
      pages.delete(page);
      into("pages").delete([id, number]);
    }
    const { steps, done } = timelineOf(history);
    const blocks = blocksOf(steps);
    for (const [block, inBlock] of blocks) {
      if (sameSteps(inBlock, before.blocks.get(block))) continue;
      const rows = inBlock.map((step) => ({ ...step, splices: splicesOf(step) }));
      into("steps").put({ document: id, block, steps: rows });
    }
    for (const block of before.blocks.keys()) {
      if (!blocks.has(block)) into("steps").delete([id, block]);
    }
    into("snapshots").put({
      document: id,
      seq: history.revision,
      steps: steps.length,
      done,
      floor: history.floor,
      ...(history.group !== undefined && { group: history.group }),
      files: [{ file: MAIN_FILE, pages: numbersOf(history.text) }],
    });
    into("journal").delete(everyRowOf(id));
    return { seq: history.revision, pages, nextPage, blocks };
  });
}

const everyFile = Effect.fnUntraced(function* (database: IDBDatabase) {
  const rows = yield* transact(database, ["documents", "files"], "readonly", (transaction) =>
    Promise.all([
      answer(transaction.objectStore("documents").getAll()),
      answer(transaction.objectStore("files").getAll()),
    ]),
  );
  // One damaged row must not hide the other documents.
  const documents = (yield* read(Rows, rows[0])).filter(Schema.is(DocumentRow));
  const files = (yield* read(Rows, rows[1])).filter(Schema.is(FileRow));
  return documents
    .toSorted((left, right) => right.opened - left.opened)
    .flatMap(({ id, main, opened }) => {
      const file = files.find((row) => row.document === id && row.file === main);
      return file ? [{ id, opened: new Date(opened), file }] : [];
    });
});

export const list = Effect.fnUntraced(function* (database: IDBDatabase) {
  const found = yield* everyFile(database);
  return found.map(({ id, opened, file }): Summary => ({ id, opened, name: file.name }));
});

/** The last opened document first. */
export const findByHandle = Effect.fnUntraced(function* (
  database: IDBDatabase,
  handle: FileSystemFileHandle,
) {
  const found: DocumentId[] = [];
  for (const { id, file } of yield* everyFile(database)) {
    if (yield* isSameFile(handle, file.handle)) found.push(id);
  }
  return found;
});

/** Never a document with a handle: the user did not give that file. */
export const findByVersion = Effect.fnUntraced(function* (
  database: IDBDatabase,
  name: string,
  hash: string,
) {
  const found = yield* everyFile(database);
  return found.find(({ file }) => !file.handle && file.name === name && file.base?.hash === hash)
    ?.id;
});

export function erase(database: IDBDatabase, id: DocumentId) {
  return transact(database, ALL, "readwrite", async (transaction) => {
    transaction.objectStore("documents").delete(id);
    transaction.objectStore("snapshots").delete(id);
    for (const name of ["files", "steps", "pages", "journal"]) {
      transaction.objectStore(name).delete(everyRowOf(id));
    }
  });
}
