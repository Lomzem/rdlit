import { Effect, Exit, Result, Scope } from "effect";
import * as documents from "#features/documents";
import * as gate from "./gate.ts";
import { replayFlush } from "./replay-flush.ts";
import { openFrame, replayDisk, replayJournal } from "./replay.ts";

export async function open(source: documents.Source) {
  const scope = Scope.makeUnsafe();
  const document = await Effect.runPromise(Scope.provide(documents.open(source), scope));
  return { ...calls(document), close: () => Effect.runPromise(Scope.close(scope, Exit.void)) };
}

function calls(document: documents.Document) {
  const { view, text, base, subscribe } = document;
  return {
    view,
    text,
    base,
    subscribe,
    edit: (changes: readonly documents.Change[], group?: string) =>
      outcomeNow(document.edit(changes, group)),
    insert: (from: number, insert: string, group?: string) =>
      outcomeNow(document.edit([{ from, to: from, insert }], group)),
    undo: () => outcomeNow(document.undo),
    redo: () => outcomeNow(document.redo),
    flush: () => outcome(document.flush),
    takeOver: () => outcome(document.takeOver),
    look: () => Effect.runSync(document.look),
    read: () => Effect.runPromise(document.read),
    resolve: (changes: readonly documents.Change[], conflict?: Conflict) =>
      outcome(document.resolve(changes, conflict)),
    saveCopy: async () => {
      const result = await Effect.runPromise(Effect.result(document.saveCopy));
      return Result.isSuccess(result) ? result.success : nameOf(result);
    },
    /** With a conflict, the text of this document replaces that version. */
    save: async (choice?: Conflict | "elsewhere") => {
      const isElsewhere = choice === "elsewhere";
      if (choice && !isElsewhere)
        await Effect.runPromise(Effect.ignore(document.resolve([], choice)));
      const saving = document.save(isElsewhere ? choice : undefined);
      const result = await Effect.runPromise(Effect.result(saving));
      const failure = Result.isFailure(result) ? result.failure : undefined;
      return {
        outcome: Result.isSuccess(result) ? result.success : nameOf(result),
        conflict: failure instanceof documents.Conflict ? failure : undefined,
        emptied: failure instanceof documents.FileError && failure.emptied === true,
      };
    },
  };
}

export type Conflict = documents.Conflict;
export type Session = Awaited<ReturnType<typeof open>>;

/** "ok", or the tag and reason of the failure. */
function nameOf(result: Result.Result<unknown, { _tag: string; reason?: string }>) {
  if (Result.isSuccess(result)) return "ok";
  const { _tag, reason } = result.failure;
  return reason ? `${_tag}:${reason}` : _tag;
}

export function outcomeNow<A, E extends { _tag: string }>(effect: Effect.Effect<A, E>) {
  return nameOf(Effect.runSync(Effect.result(effect)));
}

export async function outcome<A, E extends { _tag: string }>(effect: Effect.Effect<A, E>) {
  return nameOf(await Effect.runPromise(Effect.result(effect)));
}

function lastViewOf(source: documents.Source) {
  return Effect.scoped(Effect.map(documents.open(source), ({ view }) => view()));
}

/** The save begins in the moment when the document is open. */
export function openThenSave(source: documents.Source) {
  return outcome(Effect.scoped(Effect.flatMap(documents.open(source), ({ save }) => save())));
}

/** Each step begins in the moment when the one before ends. */
export function closeThenReopenThenRemove(source: documents.Source) {
  return Effect.runPromise(
    Effect.gen(function* () {
      const { id } = yield* lastViewOf(source);
      const { access } = yield* lastViewOf(id);
      return { access, removed: nameOf(yield* Effect.result(documents.remove(id))) };
    }),
  );
}

/** A real handle in the private file system, which no picker has to grant. */
export async function fileOnDisk(name: string, content?: string | Uint8Array<ArrayBuffer>) {
  const path = name.split("/");
  let directory = await navigator.storage.getDirectory();
  for (const part of path.slice(0, -1)) {
    directory = await directory.getDirectoryHandle(part, { create: true });
  }
  const handle = await directory.getFileHandle(path.at(-1) ?? name, { create: true });
  if (content !== undefined) await writeOutside(handle, content);
  return handle;
}

export async function writeOutside(
  handle: FileSystemFileHandle,
  content: string | Uint8Array<ArrayBuffer>,
) {
  const stream = await handle.createWritable();
  await stream.write(content);
  await stream.close();
}

export async function bytesOf(handle: FileSystemFileHandle) {
  return new Uint8Array(await (await handle.getFile()).arrayBuffer());
}

export async function textOf(handle: FileSystemFileHandle) {
  return new TextDecoder("utf-8", { ignoreBOM: true }).decode(await bytesOf(handle));
}

export function until(session: Session, reached: (view: documents.View) => boolean) {
  return new Promise<void>((resolve) => {
    if (reached(session.view())) {
      resolve();
      return;
    }
    const stop = session.subscribe(({ view }) => {
      if (!reached(view)) return;
      stop();
      resolve();
    });
  });
}

/** Deletes the storage for good while the session looks at the locks, which goes on when it knows. */
export function loseStorageAtLockQuery(session: Session) {
  const known = () => {
    gate.loseStorage(true);
    return until(session, ({ storedRevision }) => storedRevision === 0);
  };
  gate.deleteStorageAtLockQuery(known);
}

/** Types into the documents and stores them. Returns the edits that a successful flush left out. */
export async function typeAndFlush(sessions: readonly Session[]) {
  const problems = sessions.map(async (session) => {
    if (session.insert(0, "<typed>") !== "ok") return [];
    const { id, revision } = session.view();
    const flushed = await session.flush();
    const { id: now, storedRevision } = session.view();
    const isLost = flushed === "ok" && now === id && storedRevision < revision;
    return isLost ? [`flushed ${revision}, stored ${storedRevision}`] : [];
  });
  return (await Promise.all(problems)).flat();
}

/** Storage refuses each store of the shared document until it writes again. */
export async function refuseHandOver() {
  const refusing = setInterval(() => void gate.heldTransaction()?.refuse());
  await until(shared, ({ access }) => access === "write");
  clearInterval(refusing);
}

/** What an editor shows that applies only the changes of each update. */
export function follow(session: Session) {
  let text = session.text();
  session.subscribe(({ changes }) => {
    for (const { from, to, insert } of changes)
      text = text.slice(0, from) + insert + text.slice(to);
  });
  return () => text;
}

/** "late" if the call does not end soon. */
export function soon<A>(ending: Promise<A>, limit = 300) {
  return Promise.race([
    ending,
    new Promise<"late">((resolve) => setTimeout(() => resolve("late"), limit)),
  ]);
}

/** The same whole numbers below a limit for the same seed. */
function randomFrom(seed: number) {
  let state = seed;
  return (limit: number) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % limit;
  };
}

const harness = {
  gate,
  replayDisk,
  replayJournal,
  replayFlush,
  open,
  fileOnDisk,
  writeOutside,
  bytesOf,
  textOf,
  openFrame,
  until,
  loseStorageAtLockQuery,
  typeAndFlush,
  refuseHandOver,
  follow,
  soon,
  randomFrom,
  pick: () => Effect.runPromise(documents.pick),
  recent: () => Effect.runPromise(documents.recent),
  remove: (id: documents.DocumentId) => outcome(documents.remove(id)),
  closeThenReopenThenRemove,
  openThenSave,
  openOutcome: (source: documents.Source) => outcome(Effect.scoped(documents.open(source))),
};

declare global {
  var rdlit: typeof harness;
  var shared: Session;
  var opened: readonly Session[];
  var running: unknown[];
  var typing: Promise<string[]>[];
  var followed: string;
  var saving: ReturnType<Session["save"]>;
  var answer: () => void;
  var asked: Promise<void>;
  var shown: () => string;
}
globalThis.rdlit = harness;
