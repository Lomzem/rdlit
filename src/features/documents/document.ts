import { Deferred, Duration, Effect, Exit, Latch, Queue, Schedule, Scope, Semaphore } from "effect";
import type { Connection } from "./database.ts";
import * as Disk from "./disk.ts";
import {
  OutOfRange,
  ReadOnly,
  StorageError,
  TakeOverRefused,
  type Cancelled,
  type Conflict,
  type FileError,
  type InUse,
  type StorageReason,
} from "./errors.ts";
import {
  edit,
  positionOf,
  redoLast,
  replay,
  undoLast,
  type Entry,
  type History,
  type Move,
} from "./history.ts";
import { attachKnown, findKnown, type Attached } from "./identity.ts";
import { load, loadAfter, type DocumentId, type Loaded, type Version } from "./journal.ts";
import { Keeper, KNOWN, LOOSE, type Identity, type StorageState } from "./keeper.ts";
import { adopt, capture, choose, replaceChosen, replaceOwn } from "./saving.ts";
import {
  isAwaited,
  isWritten,
  queueForLock,
  tellEveryone,
  writerLock,
  type Channel,
  type Lock,
  type Message,
} from "./tabs.ts";
import { contentOf, difference, type Change } from "./text.ts";
import { Updates } from "./updates.ts";

const ASK_AGAIN = "250 millis";
const LOOK_AGAIN = "1 second";
const ANSWER_LIMIT = "5 seconds";
const RETRY = Schedule.exponential("100 millis").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.seconds(5))),
  ),
);

export interface View {
  /**
   * Changes once if the file opened without storage, has no edits, and turns out to have a stored
   * document. This document then continues as the stored one.
   */
  readonly id: DocumentId;
  readonly name: string;
  readonly revision: number;
  /** Browser storage holds the edits up to this revision. A crash cannot lose them. */
  readonly storedRevision: number;
  /** Another tab writes while it is `read`. No tab writes while it is `free`. */
  readonly access: "write" | "read" | "free";
  readonly storage: StorageState;
  /** Whether the text differs from the last known version on disk. */
  readonly edited: boolean;
  /**
   * The last look at the file found a text that this document does not know, so a save gives a
   * `Conflict`. A document without edits takes such a text instead.
   */
  readonly diskChanged: boolean;
  /** What `save` does: write the file of this document, ask for a file, or download. */
  readonly savesTo: "file" | "dialog" | "download";
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

export interface Update {
  readonly view: View;
  readonly changes: readonly Change[];
}

export interface Document {
  readonly view: () => View;
  readonly text: () => string;
  /** The text of the last known version on disk. */
  readonly base: () => string | undefined;
  /**
   * Calls `listener` before the call that caused the update returns. Updates come in the order of
   * their revisions, so an edit inside a listener comes after the current update.
   */
  readonly subscribe: (listener: (update: Update) => void) => () => void;
  /**
   * Consecutive edits with the same group are one undo step.
   */
  readonly edit: (
    changes: readonly Change[],
    group?: string,
  ) => Effect.Effect<void, ReadOnly | OutOfRange>;
  readonly undo: Effect.Effect<void, ReadOnly>;
  readonly redo: Effect.Effect<void, ReadOnly>;
  /**
   * Tries now to store every edit, and succeeds when storage holds them. Closing the scope stores
   * them too, but cannot fail. Call this first, and let the user decide if it fails. The last view
   * tells which edits storage does not hold.
   */
  readonly flush: Effect.Effect<void, StorageError>;
  /** Makes this tab the writer after the current writer stored its edits. */
  readonly takeOver: Effect.Effect<void, TakeOverRefused | StorageError>;
  /**
   * Writes the text to the file on disk. Pass a conflict to replace the version that it holds.
   * Pass "elsewhere" to let the user choose another file, which becomes the file of this document.
   * If a closed document had that file, it keeps its text and history without a file. If that
   * document is open, or this one closed in the meantime, the empty file that the dialog leaves
   * gets a copy of the text. The save fails with `InUse` or `ReadOnly` only if the file has a text
   * then. Call it from a click or a key press.
   */
  readonly save: (
    choice?: Conflict | "elsewhere",
  ) => Effect.Effect<
    "written" | "copied" | "downloaded",
    ReadOnly | Conflict | FileError | InUse | Cancelled
  >;
}

let askedToPersist = false;

/** Firefox leaves the promise pending until the user answers. */
const askToPersist = Effect.suspend(() => {
  if (askedToPersist) return Effect.void;
  askedToPersist = true;
  return Effect.tryPromise(() => navigator.storage.persist()).pipe(
    Effect.ignore,
    Effect.forkDetach,
    Effect.asVoid,
  );
});

function replayAll(history: History, entries: readonly Entry[]) {
  const moves: Move[] = [];
  for (const entry of entries) {
    const move = replay(moves.at(-1)?.history ?? history, entry);
    if (move === undefined) return undefined;
    moves.push(move);
  }
  return moves;
}

export interface Links {
  readonly connection: Connection;
  readonly inbox: Queue.Queue<Message>;
  /** Closes after the document. */
  readonly scope: Scope.Scope;
}

interface Last extends Pick<Keeper, "loaded" | "storage" | "storedRevision" | "diskChanged"> {}

/** What this tab does with the document, with what only that needs. */
type Mode =
  | { readonly is: "writing" | "handing" | "closing"; readonly keeper: Keeper }
  | {
      readonly is: "reading";
      readonly loaded: Loaded;
      readonly storage: StorageState;
      readonly isFree: boolean;
    }
  | { readonly is: "closed"; readonly last: Last };

function closed({ loaded, storage, storedRevision, diskChanged }: Last): Mode {
  return { is: "closed", last: { loaded, storage, storedRevision, diskChanged } };
}

function reading(loaded: Loaded): Mode {
  return { is: "reading", loaded, storage: { state: "saved" }, isFree: false };
}

export class LiveDocument implements Document {
  readonly #sender = crypto.randomUUID();
  readonly #connection: Connection;
  readonly #inbox: Queue.Queue<Message>;
  readonly #links: Scope.Scope;
  /** Held while the writer or the file on disk changes, but not while the user answers. */
  readonly #changing = Semaphore.makeUnsafe(1);
  readonly #taking = Semaphore.makeUnsafe(1);
  readonly #unstored = Latch.makeUnsafe();
  readonly #news = Latch.makeUnsafe();
  readonly #closed = Latch.makeUnsafe();
  readonly #updates = new Updates<Update>();
  /** The attempts of other tabs to take over that this tab has not answered. */
  readonly #asked = new Set<string>();
  #attempt: { id: string; refusal: Deferred.Deferred<never, TakeOverRefused> } | undefined;
  #id: DocumentId;
  #channel: Channel;
  #mode: Mode;

  /** Writes a document that has an identity, and reads any other. */
  constructor(attached: Attached, identity: Identity | undefined, links: Links) {
    this.#connection = links.connection;
    this.#inbox = links.inbox;
    this.#links = links.scope;
    this.#id = attached.id;
    this.#channel = attached.channel;
    this.#mode = identity ? this.#writing(attached, identity) : reading(attached.loaded);
  }

  readonly view = (): View => {
    const { loaded, storage, storedRevision, diskChanged } = this.#shown;
    const { history, file } = loaded;
    const { access } = this;
    return {
      id: this.#id,
      name: file.name,
      revision: history.revision,
      storedRevision,
      access,
      storage,
      edited: positionOf(history) !== (file.base?.position ?? 0),
      diskChanged,
      savesTo: file.handle ? "file" : Disk.saveTarget(),
      canUndo: access === "write" && history.undo !== undefined,
      canRedo: access === "write" && history.redo !== undefined,
    };
  };

  readonly text = () => contentOf(this.#shown.loaded.history.text);

  readonly base = () => {
    const { base } = this.#shown.loaded.file;
    return base && contentOf(base.text);
  };

  readonly subscribe = (listener: (update: Update) => void) => this.#updates.subscribe(listener);

  readonly edit = Effect.fnUntraced(
    { self: this },
    function* (changes: readonly Change[], group?: string) {
      const keeper = yield* this.#writer;
      const move = edit(keeper.loaded.history, changes, group);
      if (!move) yield* new OutOfRange();
      else keeper.record(move);
      yield* askToPersist;
    },
  );

  readonly undo = this.#travel(undoLast);
  readonly redo = this.#travel(redoLast);

  readonly flush: Effect.Effect<void, StorageError> = Effect.suspend(() => {
    const mode = this.#mode;
    const again = Effect.suspend(() => (this.#mode === mode ? Effect.void : this.#store));
    return Effect.andThen(this.#store, again);
  });

  readonly takeOver = this.#taking
    .withPermit(
      Effect.suspend(() => (this.#mode.is === "writing" ? Effect.void : this.#becomeWriter)),
    )
    .pipe(
      Effect.timeoutOrElse({
        duration: ANSWER_LIMIT,
        orElse: () => Effect.fail(new TakeOverRefused({ reason: "no-answer" })),
      }),
      (taking) =>
        Effect.raceFirst(
          Effect.andThen(
            this.#closed.await,
            Effect.fail(new TakeOverRefused({ reason: "closed" })),
          ),
          taking,
        ),
    );

  readonly save = (choice?: Conflict | "elsewhere") =>
    Effect.suspend((): ReturnType<Document["save"]> => {
      const { handle } = this.#shown.loaded.file;
      return handle && choice !== "elsewhere" ? this.#saveOwn(handle, choice) : this.#saveElsewhere;
    });

  readonly refresh = this.#changing.withPermit(
    Effect.gen({ self: this }, function* () {
      const mode = this.#mode;
      if (mode.is !== "writing") return;
      const { handle } = mode.keeper.loaded.file;
      const disk = handle && (yield* Disk.readGranted(handle));
      const isSame = this.#mode === mode && mode.keeper.loaded.file.handle === handle;
      if (disk && isSame) adopt(mode.keeper, disk);
    }),
  );

  readonly keepStoring = Effect.forever(
    Effect.andThen(
      this.#unstored.await,
      Effect.retry(
        Effect.suspend(() => this.flush),
        RETRY,
      ),
    ),
  );

  readonly answerTabs = Effect.suspend(() => Queue.take(this.#inbox)).pipe(
    Effect.flatMap((message) => this.#receive(message)),
    Effect.forever,
  );

  /** Reads what the writer stored, once for all the news that came in the meantime. */
  readonly followWriter = Effect.forever(
    Effect.andThen(
      this.#news.await,
      Effect.suspend(() => {
        this.#news.closeUnsafe();
        return this.#follow;
      }).pipe(
        Effect.tapError(({ reason }) =>
          Effect.sync(() => this.#showReading({ storage: { state: "stale", reason } })),
        ),
        Effect.retry(RETRY),
      ),
    ),
  );

  /** The browser sends no event when a writer goes away. */
  readonly watchWriter = Effect.sleep(LOOK_AGAIN).pipe(
    Effect.andThen(Effect.suspend(() => isWritten(this.#id))),
    Effect.tap((written) => Effect.sync(() => this.#showReading({ isFree: !written }))),
    Effect.ignore,
    Effect.forever,
  );

  /** No edit comes in any more, while the last ones are still on their way to storage. */
  stop() {
    const mode = this.#mode;
    if (mode.is === "closing" || mode.is === "closed") return;
    this.#mode = "keeper" in mode ? { ...mode, is: "closing" } : closed(this.#shown);
    this.#closed.openUnsafe();
    this.#publish();
  }

  /** Waits for a file that changes. After that, no file changes. */
  readonly close = Effect.suspend(() => {
    this.stop();
    return Effect.gen({ self: this }, function* () {
      yield* this.#changing.withPermit(Effect.void);
      const mode = this.#mode;
      if (mode.is !== "closing") return;
      yield* Effect.ignore(mode.keeper.flush);
      yield* mode.keeper.whileIdle(Effect.sync(() => this.#leave(closed(this.#shown))));
    });
  });

  /** Shows that storage does not work before the first attempt to store. */
  fail(reason: StorageReason) {
    if ("keeper" in this.#mode) this.#mode.keeper.fail(reason);
  }

  lose() {
    if ("keeper" in this.#mode) this.#mode.keeper.doubt();
    this.#news.openUnsafe();
    this.#publish();
  }

  get access() {
    if (this.#mode.is === "writing") return "write";
    return this.#mode.is === "reading" && this.#mode.isFree ? "free" : "read";
  }

  get #shown(): Last {
    const mode = this.#mode;
    if ("keeper" in mode) return mode.keeper;
    if (mode.is === "closed") return mode.last;
    const { loaded, storage } = mode;
    const storedRevision = storage.state === "saved" ? loaded.history.revision : 0;
    return { loaded, storage, storedRevision, diskChanged: false };
  }

  readonly #writer = Effect.suspend(() =>
    this.#mode.is === "writing" ? Effect.succeed(this.#mode.keeper) : Effect.fail(new ReadOnly()),
  );

  readonly #store = Effect.suspend(() => {
    if ("keeper" in this.#mode) return this.#mode.keeper.flush;
    const { storage } = this.#shown;
    return storage.state === "unsaved" ? Effect.fail(new StorageError(storage)) : Effect.void;
  });

  #writing(attached: Omit<Attached, "channel">, identity: Identity): Mode {
    const keeper: Keeper = new Keeper(attached, identity, this.#connection, {
      changed: (changes) => this.#publish(changes),
      stored: () => this.#channel.send({ type: "stored" }),
      join: Effect.suspend(() => this.#join(keeper)),
    });
    return { is: "writing", keeper };
  }

  #leave(mode: Mode, changes?: readonly Change[]) {
    const before = this.#mode;
    this.#mode = mode;
    if ("keeper" in before) before.keeper.release();
    this.#publish(changes);
  }

  #showReading(change: { readonly storage: StorageState } | { readonly isFree: boolean }) {
    const mode = this.#mode;
    if (mode.is !== "reading") return;
    const next = { ...mode, ...change };
    this.#mode = next;
    const isSame =
      next.isFree === mode.isFree && JSON.stringify(next.storage) === JSON.stringify(mode.storage);
    if (!isSame) this.#publish();
  }

  /** Each document has its own listener, so that one cannot remove the question of another. */
  readonly #askBeforeClosing = (event: BeforeUnloadEvent) => event.preventDefault();

  #publish(changes: readonly Change[] = []) {
    const view = this.view();
    if ("keeper" in this.#mode && view.storage.state !== "saved") {
      this.#unstored.openUnsafe();
      addEventListener("beforeunload", this.#askBeforeClosing);
    } else {
      this.#unstored.closeUnsafe();
      removeEventListener("beforeunload", this.#askBeforeClosing);
    }
    this.#updates.publish({ view, changes });
  }

  #travel(move: typeof undoLast) {
    return Effect.suspend(() =>
      Effect.flatMap(this.#writer, (keeper) => {
        const moved = move(keeper.loaded.history);
        if (moved) keeper.record(moved);
        return Effect.void;
      }),
    );
  }

  /** A document without a change gives way to an older one of the same file. */
  readonly #join = Effect.fnUntraced({ self: this }, function* (keeper: Keeper) {
    const [older] = yield* findKnown(this.#connection, keeper.loaded.file);
    if (older === undefined) return false;
    const links = yield* Scope.fork(this.#links);
    const attached = yield* attachKnown(this.#connection, older, this.#inbox).pipe(
      Scope.provide(links),
      Effect.catchTags({
        NotFound: () => Effect.succeed(undefined),
        StorageError: (error) =>
          error.reason === "damaged" ? Effect.succeed(undefined) : Effect.fail(error),
      }),
    );
    const handle = attached?.lock && attached.loaded.file.handle;
    const disk = handle && (yield* Disk.readGranted(handle));
    if (attached && keeper.isFresh && this.#mode.is === "writing") {
      const { id, channel, loaded, lock } = attached;
      const mode = lock ? this.#writing(attached, KNOWN) : reading(loaded);
      this.#id = id;
      this.#channel = channel;
      this.#news.openUnsafe();
      this.#leave(mode, difference(this.text(), contentOf(loaded.history.text)));
      if (disk && "keeper" in mode) adopt(mode.keeper, disk);
      return true;
    }
    yield* Scope.close(links, Exit.void);
    return this.#mode.is === "closing";
  });

  readonly #saveOwn = Effect.fnUntraced(
    { self: this },
    function* (handle: FileSystemFileHandle, accepted: Conflict | undefined) {
      const { isLoose } = yield* this.#writer;
      yield* Disk.requireWrite(handle);
      // Another document can turn out to have the file.
      if (isLoose) yield* Effect.ignore(this.flush);
      return yield* this.#changing.withPermit(
        Effect.flatMap(this.#writer, (keeper) => replaceOwn(keeper, accepted)),
      );
    },
  );

  readonly #saveElsewhere = Effect.gen({ self: this }, function* () {
    const keeper = yield* this.#writer;
    const { name, bom } = keeper.loaded.file;
    const mine = capture(keeper);
    // The save dialog empties the file that the user chooses, so the text must be ready before.
    const { bytes, hash } = yield* Disk.encode(contentOf(mine.text), bom);
    const next = { ...mine, hash };
    return yield* Effect.uninterruptible(
      Effect.gen({ self: this }, function* () {
        const handle = yield* Disk.pickTarget(name);
        if (handle) return yield* this.#saveChosen(keeper, handle, next, bytes);
        const leave = Effect.sync(() => {
          keeper.changeFile({ handle: undefined, base: next, writing: undefined });
          return "downloaded" as const;
        });
        const download = Effect.andThen(Disk.download(bytes, name), keeper.whileIdle(leave));
        return yield* this.#changeFileOf(keeper, download);
      }),
    );
  });

  /** After a dialog, another document or another tab can have the text that the user saves. */
  #changeFileOf<A, E>(keeper: Keeper, change: Effect.Effect<A, E>) {
    return this.#changing.withPermit(
      Effect.flatMap(this.#writer, (now): Effect.Effect<A, E | ReadOnly> =>
        now === keeper ? change : Effect.fail(new ReadOnly()),
      ),
    );
  }

  /** The dialog emptied the file, so a refusal would leave it without a text. */
  readonly #saveChosen = Effect.fnUntraced(
    { self: this },
    function* (
      keeper: Keeper,
      handle: FileSystemFileHandle,
      next: Version,
      bytes: Uint8Array<ArrayBuffer>,
    ) {
      const chosen = yield* choose(handle, next, bytes);
      const copy = <E>(refusal: E) =>
        chosen.isEmpty ? Effect.as(chosen.replace, "copied" as const) : Effect.fail(refusal);
      return yield* this.#changeFileOf(keeper, replaceChosen(keeper, chosen)).pipe(
        Effect.catchTags({
          InUse: (refusal) => copy(refusal),
          ReadOnly: (refusal) => copy(refusal),
        }),
      );
    },
    Effect.ensuring(tellEveryone({ type: "disk", from: this.#sender })),
  );

  readonly #receive = Effect.fnUntraced({ self: this }, function* (message: Message) {
    if (message.type === "stored") {
      this.#news.openUnsafe();
    } else if (message.type === "disk") {
      if (message.from !== this.#sender) yield* Effect.forkScoped(this.refresh);
    } else if (message.type === "ask") {
      const isAnswering = this.#asked.size > 0;
      this.#asked.add(message.attempt);
      if (!isAnswering) yield* Effect.forkScoped(this.#handOver);
    } else if (message.attempt === this.#attempt?.id) {
      yield* Deferred.fail(this.#attempt.refusal, new TakeOverRefused({ reason: message.reason }));
    }
  });

  readonly #follow = this.#changing.withPermit(
    Effect.gen({ self: this }, function* () {
      const mode = this.#mode;
      if (mode.is !== "reading") return;
      const entries = yield* this.#connection.use((database) =>
        loadAfter(database, this.#id, mode.loaded),
      );
      const moves = entries && replayAll(mode.loaded.history, entries);
      if (moves) {
        for (const { history, changes } of moves)
          this.#showLoaded({ ...mode.loaded, history }, changes);
      } else if (!(yield* this.#reload)) yield* new StorageError({ reason: "gone" });
      this.#showReading({ storage: { state: "saved" } });
    }),
  );

  #showLoaded(loaded: Loaded, changes: readonly Change[]) {
    if (this.#mode.is !== "reading") return;
    this.#mode = { ...this.#mode, loaded };
    this.#publish(changes);
  }

  /** Returns whether storage has the document. */
  readonly #reload = Effect.gen({ self: this }, function* () {
    const loaded = yield* this.#connection.use((database) => load(database, this.#id));
    if (loaded === undefined) return false;
    const before = this.#shown.loaded.history;
    const same = before.revision === loaded.history.revision;
    const now = contentOf(loaded.history.text);
    this.#showLoaded(loaded, same ? [] : difference(contentOf(before.text), now));
    return true;
  });

  /** Lets go only while a tab still waits, so an attempt that ended changes nothing. */
  readonly #handOver = this.#changing.withPermit(
    Effect.gen({ self: this }, function* () {
      const mode = this.#mode;
      if (mode.is !== "writing" || !(yield* isAwaited(this.#id))) return;
      const { keeper } = mode;
      const handing: Mode = { is: "handing", keeper };
      this.#mode = handing;
      this.#publish();
      yield* Effect.gen({ self: this }, function* () {
        yield* keeper.flush;
        if (!(yield* isAwaited(this.#id))) return;
        yield* keeper.whileIdle(
          Effect.sync(() => {
            if (this.#mode === handing) this.#leave(reading(keeper.loaded));
          }),
        );
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            if (this.#mode !== handing) return;
            this.#mode = mode;
            this.#publish();
          }),
        ),
      );
    }).pipe(
      Effect.catch(({ reason }) =>
        Effect.sync(() => {
          for (const attempt of this.#asked)
            this.#channel.send({ type: "refuse", attempt, reason });
        }),
      ),
      Effect.ensuring(Effect.sync(() => this.#asked.clear())),
    ),
  );

  readonly #becomeWriter = Effect.gen({ self: this }, function* () {
    const attempt = crypto.randomUUID();
    const refusal = yield* Deferred.make<never, TakeOverRefused>();
    this.#attempt = { id: attempt, refusal };
    const lock = queueForLock(writerLock(this.#id));
    const ask = Effect.sync(() => this.#channel.send({ type: "ask", attempt }));
    yield* lock.granted.pipe(
      Effect.raceFirst(Deferred.await(refusal)),
      Effect.raceFirst(Effect.andThen(ask, Effect.sleep(ASK_AGAIN)).pipe(Effect.forever)),
      Effect.andThen(this.#changing.withPermit(this.#writeWith(lock))),
      // The time limit can end this attempt just after it succeeded.
      Effect.onError(() =>
        Effect.sync(() => {
          if (!("keeper" in this.#mode)) lock.release();
        }),
      ),
    );
  });

  /** If storage lost the document, this tab has the last copy, and another one can have the file. */
  #writeWith(lock: Lock) {
    return Effect.flatMap(this.#reload, (isStored) => {
      const mode = this.#mode;
      if (mode.is !== "reading") return Effect.fail(new TakeOverRefused({ reason: "closed" }));
      const attached = { id: this.#id, loaded: mode.loaded, lock };
      this.#mode = this.#writing(attached, isStored ? KNOWN : LOOSE);
      this.#publish();
      return Effect.void;
    });
  }
}
