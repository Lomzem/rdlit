import {
  Deferred,
  Duration,
  Effect,
  Exit,
  Latch,
  Option,
  Queue,
  Result,
  Schedule,
  Scope,
  Semaphore,
} from "effect";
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
import { edit, redoLast, undoLast, type Move } from "./history.ts";
import { attachKnown, claimFile, findKnown, type Attached } from "./identity.ts";
import { isEdited, type DocumentId, type Loaded, type Version } from "./journal.ts";
import { Keeper, type StorageState, type Unread } from "./keeper.ts";
import { Reader } from "./reader.ts";
import { adopt, capture, choose, giveUp, replaceChosen, replaceOwn, settle } from "./saving.ts";
import {
  identifying,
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
/** Many programs empty a file before they write it. */
const WRITTEN = "250 millis";
const LOOK_AGAIN = "1 second";
const ANSWER_LIMIT = "5 seconds";
const REFUSE_CLOSED = Effect.fail(new TakeOverRefused({ reason: "closed" }));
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
  /** Whether the text differs from the last known version on disk, or the file is gone. */
  readonly edited: boolean;
  /** The time of the last edit, also of one from before the document opened. */
  readonly changed: Date | undefined;
  /**
   * The last look at the file found this text, which the document does not know. A save fails with
   * it. A document without edits takes such a text instead.
   */
  readonly conflict: Conflict | undefined;
  /**
   * Why the text can be older than the file: the first read still runs, or the last one failed. It
   * is `denied` until `read` if the browser has to ask the user.
   */
  readonly unread: Unread | undefined;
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
  /** The file on disk. It has none before the first save, or if the browser cannot keep one. */
  readonly handle: () => FileSystemFileHandle | undefined;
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
  /** Looks at the file again, for example when the user comes back to the page. */
  readonly look: Effect.Effect<void>;
  /** Asks the user for the file if the browser has to, and looks at it. Call it from a click. */
  readonly read: Effect.Effect<void>;
  /**
   * Goes on from the version of a conflict, or from the last known version without one. The changes
   * are one undo step. The next save replaces that version without another conflict.
   */
  readonly resolve: (
    changes: readonly Change[],
    conflict?: Conflict,
  ) => Effect.Effect<void, ReadOnly | OutOfRange>;
  /**
   * Writes the text to the file on disk. It fails with a conflict until `resolve` settles it. Pass
   * "elsewhere" to let the user choose another file, which becomes the file of this document.
   * If a closed document had that file, it keeps its text and history without a file. If that
   * document is open, or this one closed in the meantime, the empty file that the dialog leaves
   * gets a copy of the text. The save fails with `InUse` or `ReadOnly` only if the file has a text
   * then. After a download the edits still count as unsaved, until the user opens that file. Call
   * it from a click or a key press.
   */
  readonly save: (
    choice?: "elsewhere",
  ) => Effect.Effect<
    "written" | "copied" | "downloaded",
    ReadOnly | Conflict | FileError | InUse | Cancelled
  >;
  /**
   * Writes the text to a file that the user chooses, or downloads it. The document keeps its own
   * file and its edits. A tab that reads along can do this too.
   */
  readonly saveCopy: Effect.Effect<"copied" | "downloaded", FileError | Cancelled>;
  /** Downloads the text under its own name. This is no save, so the edits stay. */
  readonly download: Effect.Effect<void, FileError>;
}

/** Reads once for all the news that came in the meantime. */
function hear<E>(news: Latch.Latch, read: Effect.Effect<void, E>) {
  const next = Effect.suspend(() => {
    news.closeUnsafe();
    return read;
  });
  return Effect.forever(Effect.andThen(news.await, next));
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

export interface Links {
  readonly connection: Connection;
  readonly inbox: Queue.Queue<Message>;
  /** Closes after the document. */
  readonly scope: Scope.Scope;
}

interface Last extends Pick<
  Keeper,
  "loaded" | "storage" | "storedRevision" | "conflict" | "unread"
> {}

/** What this tab does with the document, and who knows its text. */
type Mode =
  | { readonly is: "writing" | "handing" | "closing"; readonly shown: Keeper }
  | { readonly is: "reading"; readonly shown: Reader }
  | { readonly is: "closed"; readonly shown: Last };

function closed(shown: Last, storage: StorageState = shown.storage): Mode {
  const { loaded, storedRevision, conflict, unread } = shown;
  return { is: "closed", shown: { loaded, storage, storedRevision, conflict, unread } };
}

export class LiveDocument implements Document {
  readonly #sender = crypto.randomUUID();
  readonly #connection: Connection;
  readonly #inbox: Queue.Queue<Message>;
  readonly #links: Scope.Scope;
  /**
   * Who writes the document, which file it has and what that file holds change only in this lane.
   * An edit, its store, and the end of the document do not wait for it, so an operation looks at
   * them again after each wait. A question to the user never runs in the lane.
   */
  readonly #lane = Semaphore.makeUnsafe(1);
  readonly #taking = Semaphore.makeUnsafe(1);
  readonly #unstored = Latch.makeUnsafe();
  readonly #news = Latch.makeUnsafe();
  readonly #diskNews = Latch.makeUnsafe();
  readonly #closed = Latch.makeUnsafe();
  /** Closed while this tab hands over. */
  readonly #settled = Latch.makeUnsafe(true);
  readonly #updates = new Updates<Update>();
  /** The attempts of other tabs to take over that this tab has not answered. */
  readonly #asked = new Set<string>();
  #attempt: { id: string; refusal: Deferred.Deferred<never, TakeOverRefused> } | undefined;
  #id: DocumentId;
  #channel: Channel;
  #mode: Mode;

  constructor(attached: Attached, isKnown: boolean, links: Links) {
    this.#connection = links.connection;
    this.#inbox = links.inbox;
    this.#links = links.scope;
    this.#id = attached.id;
    this.#channel = attached.channel;
    this.#mode = this.#start(attached, isKnown);
    links.connection.onLost = () => this.#lose();
    // The tab just read the file of a new document.
    if (isKnown) this.#diskNews.openUnsafe();
    this.#publish();
  }

  readonly view = (): View => {
    const { loaded, storage, storedRevision, conflict, unread } = this.#mode.shown;
    const { history, file } = loaded;
    const { access } = this;
    return {
      id: this.#id,
      name: file.name,
      revision: history.revision,
      storedRevision,
      access,
      storage,
      edited: isEdited(loaded),
      changed: loaded.changed === undefined ? undefined : new Date(loaded.changed),
      conflict,
      unread,
      savesTo: file.handle ? "file" : Disk.saveTarget(),
      canUndo: access === "write" && history.undo !== undefined,
      canRedo: access === "write" && history.redo !== undefined,
    };
  };

  readonly text = () => contentOf(this.#mode.shown.loaded.history.text);

  readonly base = () => {
    const { base } = this.#mode.shown.loaded.file;
    return base && contentOf(base.text);
  };

  readonly handle = () => this.#mode.shown.loaded.file.handle;

  readonly subscribe = (listener: (update: Update) => void) => this.#updates.subscribe(listener);

  readonly edit = Effect.fnUntraced(
    { self: this },
    function* (changes: readonly Change[], group?: string) {
      const keeper = yield* this.#writer;
      const move = edit(keeper.loaded.history, changes, group);
      if (!move) return yield* new OutOfRange();
      this.#change(keeper, move);
      return yield* askToPersist;
    },
  );

  readonly look = Effect.sync(() => {
    this.#diskNews.openUnsafe();
  });

  readonly read = Effect.gen({ self: this }, function* () {
    const { handle } = this.#mode.shown.loaded.file;
    if (!handle) return;
    if (yield* Effect.isSuccess(Disk.requirePermission(handle, "read"))) {
      const keeper = this.#keeper;
      if (keeper?.unread) keeper.unread = "reading";
    }
    yield* this.look;
  });

  readonly resolve = Effect.fnUntraced(
    { self: this },
    function* (changes: readonly Change[], conflict?: Conflict) {
      const keeper = yield* this.#writer;
      yield* this.edit(changes);
      const mine = capture(keeper);
      yield* this.#changeFileOf(
        keeper,
        Effect.sync(() => settle(keeper, mine, conflict)),
      );
    },
  );

  readonly undo = this.#travel(undoLast);
  readonly redo = this.#travel(redoLast);

  readonly flush = Effect.suspend(() => this.#store(this.#lane.withPermit(this.#identify)));

  readonly takeOver = this.#taking.withPermit(Effect.suspend(() => this.#becomeWriter)).pipe(
    Effect.timeoutOrElse({
      duration: ANSWER_LIMIT,
      orElse: () => Effect.fail(new TakeOverRefused({ reason: "no-answer" })),
    }),
    Effect.raceFirst(Effect.andThen(this.#closed.await, REFUSE_CLOSED)),
  );

  readonly save = (choice?: "elsewhere") =>
    Effect.suspend((): ReturnType<Document["save"]> => {
      const { handle } = this.#mode.shown.loaded.file;
      return handle && choice === undefined ? this.#saveOwn(handle) : this.#saveElsewhere;
    });

  readonly saveCopy = Effect.gen({ self: this }, function* () {
    const { history, file } = this.#mode.shown.loaded;
    const { bytes } = yield* Disk.encode(contentOf(history.text), file.bom);
    const name = `copy-${file.name}`;
    return yield* Effect.uninterruptible(
      Effect.gen({ self: this }, function* () {
        const handle = yield* Disk.pickTarget(name);
        if (!handle) return yield* Effect.as(Disk.download(bytes, name), "downloaded" as const);
        const copied = Effect.flatMap(choose(handle, bytes), ({ replace }) => replace);
        // The user can choose a file that a document has, also the one of this document.
        return yield* copied.pipe(
          Effect.as("copied" as const),
          Effect.ensuring(Effect.andThen(this.#tellAboutDisk, this.look)),
        );
      }),
    );
  });

  readonly download = Effect.suspend(() => {
    const { history, file } = this.#mode.shown.loaded;
    return Effect.flatMap(Disk.encode(contentOf(history.text), file.bom), ({ bytes }) =>
      Disk.download(bytes, file.name),
    );
  });

  /** The first attempt to store. `flush` would wait for the lock that the opening tab has. */
  begin(displaced?: readonly DocumentId[]) {
    const keeper = this.#keeper;
    return keeper ? Effect.ignore(keeper.store(displaced)) : Effect.void;
  }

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

  readonly followWriter = Effect.suspend(() =>
    hear(this.#news, Effect.retry(this.#lane.withPermit(this.#follow), RETRY)),
  );
  readonly followDisk = Effect.suspend(() => hear(this.#diskNews, this.#look));

  /** The browser sends no event when a writer goes away. */
  readonly watchWriter = Effect.sleep(LOOK_AGAIN).pipe(
    Effect.andThen(Effect.suspend(() => isWritten(this.#id))),
    Effect.tap((written) =>
      Effect.sync(() => {
        if (this.#mode.is === "reading") this.#mode.shown.isFree = !written;
      }),
    ),
    Effect.ignore,
    Effect.forever,
  );

  /** No edit comes in any more, while the last ones are still on their way to storage. */
  stop() {
    const mode = this.#mode;
    if (mode.is === "closing" || mode.is === "closed") return;
    this.#mode = mode.is === "reading" ? closed(mode.shown) : { ...mode, is: "closing" };
    this.#closed.openUnsafe();
    this.#publish();
  }

  /** The end waits for a file that changes. The last edits do not. */
  readonly close = Effect.gen({ self: this }, function* () {
    this.stop();
    const ended = yield* this.#lane.withPermitsIfAvailable(1)(this.#end);
    if (Option.isSome(ended)) return;
    yield* this.begin();
    yield* this.#lane.withPermit(this.#end);
  });

  readonly #end = Effect.gen({ self: this }, function* () {
    yield* Effect.ignore(this.#store(this.#identify));
    const { shown } = this.#mode;
    const isUnmissed = this.#keeper?.isFresh;
    yield* this.#leave(this.#mode, () =>
      closed(shown, isUnmissed ? { state: "saved" } : shown.storage),
    );
  });

  /** Whether a source is this document or the file that it has. */
  has(source: DocumentId | FileSystemFileHandle | File) {
    if (typeof source === "string") return Effect.succeed(source === this.#id);
    const { name, handle } = this.#mode.shown.loaded.file;
    if (source instanceof File) return Effect.succeed(!handle && source.name === name);
    return Disk.isSameFile(source, handle);
  }

  /** The user opened a file with this version, so an earlier download of it worked. */
  confirmDownload(hash: string) {
    const { writing } = this.#mode.shown.loaded.file;
    if (writing?.hash !== hash) return;
    this.#keeper?.changeFile({ base: writing, writing: undefined, gone: undefined });
  }

  /** Shows that storage does not work before the first attempt to store. */
  fail(reason: StorageReason) {
    this.#keeper?.fail(reason);
  }

  get access() {
    if (this.#mode.is === "writing") return "write";
    return this.#mode.is === "reading" && this.#mode.shown.isFree ? "free" : "read";
  }

  get #keeper() {
    return this.#mode.shown instanceof Keeper ? this.#mode.shown : undefined;
  }

  #lose() {
    this.#news.openUnsafe();
    this.#publish();
  }

  readonly #writer = Effect.suspend(() =>
    this.#mode.is === "writing" ? Effect.succeed(this.#mode.shown) : Effect.fail(new ReadOnly()),
  );

  /** Reads a known document along if another tab has the lock. A new one has no lock yet. */
  #start(attached: Omit<Attached, "channel">, isKnown: boolean): Mode {
    const { id, loaded, lock, losses } = attached;
    if (losses !== this.#connection.losses) this.#news.openUnsafe();
    if (isKnown && !lock) return this.#readAlong(id, loaded);
    const stored = (revision: number) => this.#channel.send({ type: "stored", revision });
    const listener = { changed: this.#changed, stored };
    return { is: "writing", shown: new Keeper(attached, isKnown, this.#connection, listener) };
  }

  #readAlong(id: DocumentId, loaded: Loaded): Mode {
    return { is: "reading", shown: new Reader(id, loaded, this.#connection, this.#changed) };
  }

  readonly #changed = (changes: readonly Change[]) => this.#publish(changes);

  /**
   * Stores what memory holds at the call, and again if storage loses it in the meantime. If an
   * older document takes over, the text of that one counts.
   */
  #store(
    identify: Effect.Effect<void, StorageError>,
    asked?: { readonly keeper: Keeper; readonly loaded: Loaded },
  ): Effect.Effect<void, StorageError> {
    return Effect.suspend(() => {
      const keeper = this.#keeper;
      if (!keeper) {
        const { storage } = this.#mode.shown;
        return storage.state === "unsaved" ? Effect.fail(new StorageError(storage)) : Effect.void;
      }
      const goal = asked?.keeper === keeper ? asked : { keeper, loaded: keeper.loaded };
      // Without a change, nobody misses a document that closes.
      const isUnmissed = keeper.isFresh && this.#mode.is === "closing";
      if (keeper.holds(goal.loaded) || keeper.isBlank || isUnmissed) return Effect.void;
      return Effect.andThen(
        keeper.isLoose ? identify : keeper.store(undefined, goal.loaded),
        this.#store(identify, goal),
      );
    });
  }

  /** Makes storage know who has the file: an older document that takes over, or this one. */
  readonly #identify = Effect.gen({ self: this }, function* () {
    const keeper = this.#keeper;
    if (!keeper?.isLoose) return;
    const displaced = yield* Effect.gen({ self: this }, function* () {
      yield* identifying;
      if (keeper.isFresh) yield* this.#join(keeper);
      if (this.#keeper !== keeper || (keeper.isFresh && this.#mode.is === "closing"))
        return undefined;
      return yield* claimFile(this.#connection, this.#id, keeper.loaded.file);
    }).pipe(
      Effect.catchTag("InUse", () => {
        keeper.loseFile();
        return Effect.succeed([]);
      }),
      Effect.tapError(({ reason }) => Effect.sync(() => keeper.fail(reason))),
    );
    yield* keeper.store(displaced);
  }).pipe(Effect.scoped);

  /**
   * Only while no store runs, because a store needs the lock of the writer. A listener can close
   * the document as soon as it sees that this tab let go, and the lock must go back all the same.
   */
  #leave(from: Mode, next: () => Mode | undefined) {
    const keeper = from.shown;
    if (!(keeper instanceof Keeper)) return Effect.void;
    const leave = Effect.suspend(() => {
      const mode = this.#mode === from && next();
      if (!mode) return Effect.void;
      this.#mode = mode;
      this.#publish();
      return keeper.release;
    });
    return keeper.whileIdle(Effect.uninterruptible(leave));
  }

  /** Each document has its own listener, so that one cannot remove the question of another. */
  readonly #askBeforeClosing = (event: BeforeUnloadEvent) => event.preventDefault();

  #publish(changes: readonly Change[] = []) {
    const view = this.view();
    const keeper = view.storage.state === "saved" ? undefined : this.#keeper;
    if (keeper) this.#unstored.openUnsafe();
    else this.#unstored.closeUnsafe();
    if (keeper?.isFresh === false) addEventListener("beforeunload", this.#askBeforeClosing);
    else removeEventListener("beforeunload", this.#askBeforeClosing);
    this.#updates.publish({ view, changes });
  }

  #travel(move: typeof undoLast) {
    return Effect.suspend(() =>
      Effect.flatMap(this.#writer, (keeper) => {
        const moved = move(keeper.loaded.history);
        if (moved) this.#change(keeper, moved);
        return Effect.void;
      }),
    );
  }

  #change(keeper: Keeper, move: Move) {
    if (move.changes.length > 0) keeper.touch();
    keeper.record(move);
  }

  /** A document without a change gives way to an older one of the same file. */
  readonly #join = Effect.fnUntraced({ self: this }, function* (keeper: Keeper) {
    const [older] = yield* findKnown(this.#connection, keeper.loaded.file);
    if (older === undefined) return;
    const links = yield* Scope.fork(this.#links);
    const attached = yield* attachKnown(this.#connection, older, this.#inbox).pipe(
      Scope.provide(links),
      Effect.catchTags({
        NotFound: () => Effect.succeed(undefined),
        StorageError: (error) =>
          error.reason === "damaged" ? Effect.succeed(undefined) : Effect.fail(error),
      }),
    );
    if (!attached || !keeper.isFresh || this.#mode.is !== "writing") {
      yield* Scope.close(links, Exit.void);
      return;
    }
    const changes = difference(this.text(), contentOf(attached.loaded.history.text));
    this.#id = attached.id;
    this.#channel = attached.channel;
    this.#mode = this.#start(attached, true);
    this.#news.openUnsafe();
    yield* this.look;
    this.#publish(changes);
    yield* keeper.release;
  });

  /**
   * Takes the text of the disk, if this document has no edits. A large file on a slow drive can take
   * minutes, so only the end of the look has the lane. If the file or what the document knows about
   * it changed meanwhile, neither the text nor an error counts, and the look goes again.
   */
  readonly #look = Effect.gen({ self: this }, function* () {
    const mode = this.#mode;
    if (mode.is !== "writing") return;
    const { shown: keeper } = mode;
    const { news } = keeper;
    const { handle } = keeper.loaded.file;
    if (!handle) return;
    const reading = Effect.result(Disk.readGranted(handle));
    const first = yield* reading;
    const isHalf =
      Result.isSuccess(first) && first.success.content === "" && !isEdited(keeper.loaded);
    const read = isHalf ? yield* Effect.delay(reading, WRITTEN) : first;
    const isOld = () => this.#mode !== mode || keeper.loaded.file.handle !== handle;
    const end = Effect.gen({ self: this }, function* () {
      // An old file on a slow drive must not hold the lane.
      if (isOld()) return;
      const found = yield* Effect.fromResult(read).pipe(
        Effect.tap((disk) => Disk.requireUnchanged(handle, disk)),
        Effect.result,
      );
      if (isOld()) return;
      if (keeper.news !== news) yield* this.look;
      else if (Result.isSuccess(found)) adopt(keeper, found.success);
      else if (found.failure.reason === "changed") yield* this.look;
      else giveUp(keeper, found.failure.reason);
    });
    yield* this.#lane.withPermit(end);
  });

  readonly #tellAboutDisk = tellEveryone({ type: "disk", from: this.#sender });

  readonly #saveOwn = Effect.fnUntraced(
    { self: this },
    function* (handle: FileSystemFileHandle) {
      yield* this.#writer;
      yield* Disk.requirePermission(handle, "readwrite");
      return yield* this.#lane.withPermit(replaceOwn(this.#writer, this.#identify));
    },
    // Without storage, nobody knows whether another tab has the file.
    Effect.tap(() => (this.#keeper?.isSure === false ? this.#tellAboutDisk : Effect.void)),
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
        // The browser does not tell whether the user got the file, so the edits stay unsaved.
        const leave = Effect.sync(() => {
          keeper.touch();
          keeper.changeFile({ writing: next });
          return "downloaded" as const;
        });
        const download = Effect.andThen(Disk.download(bytes, name), leave);
        return yield* this.#changeFileOf(keeper, download);
      }),
    );
  });

  /** After a dialog, another document or another tab can have the text that the user saves. */
  #changeFileOf<A, E>(keeper: Keeper, change: Effect.Effect<A, E>) {
    return this.#lane.withPermit(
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
      const chosen = yield* choose(handle, bytes);
      const copy = <E>(refusal: E) =>
        chosen.isEmpty ? Effect.as(chosen.replace, "copied" as const) : Effect.fail(refusal);
      const file = { name: handle.name, handle };
      const claim = Effect.andThen(
        identifying,
        Effect.suspend(() => claimFile(this.#connection, this.#id, file)),
      );
      return yield* this.#changeFileOf(keeper, replaceChosen(keeper, next, chosen, claim)).pipe(
        Effect.catchTags({
          InUse: (refusal) => copy(refusal),
          ReadOnly: (refusal) => copy(refusal),
        }),
      );
    },
    Effect.ensuring(this.#tellAboutDisk),
  );

  readonly #receive = Effect.fnUntraced({ self: this }, function* (message: Message) {
    if (message.type === "stored") {
      if (this.#mode.is === "reading") this.#mode.shown.hear(message.revision);
      this.#news.openUnsafe();
    } else if (message.type === "disk") {
      if (message.from !== this.#sender) this.#diskNews.openUnsafe();
    } else if (message.type === "ask") {
      const isAnswering = this.#asked.size > 0;
      this.#asked.add(message.attempt);
      if (!isAnswering) yield* Effect.forkScoped(this.#handOver);
    } else if (message.attempt === this.#attempt?.id) {
      yield* Deferred.fail(this.#attempt.refusal, new TakeOverRefused({ reason: message.reason }));
    }
  });

  readonly #follow = Effect.suspend(() =>
    this.#mode.is === "reading" ? this.#mode.shown.follow : Effect.void,
  );

  /** Lets go only while a tab still waits, so an attempt that ended changes nothing. */
  readonly #handOver = this.#lane.withPermit(
    Effect.gen({ self: this }, function* () {
      const mode = this.#mode;
      if (mode.is !== "writing" || !(yield* isAwaited(this.#id)) || this.#mode !== mode) return;
      const { shown: keeper } = mode;
      const handing: Mode = { is: "handing", shown: keeper };
      this.#mode = handing;
      this.#settled.closeUnsafe();
      this.#publish();
      yield* Effect.gen({ self: this }, function* () {
        yield* this.#store(this.#identify);
        if (!(yield* isAwaited(this.#id))) return;
        const { loaded } = keeper;
        const next = () => this.#readAlong(this.#id, loaded);
        // Storage can go away after the store. The other tab then asks again.
        yield* this.#leave(handing, () => (keeper.holds(loaded) ? next() : undefined));
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            this.#settled.openUnsafe();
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

  /** A tab that hands over asks only if it lost the lock then. */
  readonly #becomeWriter: Effect.Effect<void, TakeOverRefused | StorageError> = Effect.suspend(
    () => {
      const { is } = this.#mode;
      if (is === "writing") return Effect.void;
      if (is === "reading") return this.#askForLock;
      if (is !== "handing") return REFUSE_CLOSED;
      return Effect.andThen(this.#settled.await, this.#becomeWriter);
    },
  );

  readonly #askForLock = Effect.gen({ self: this }, function* () {
    const attempt = crypto.randomUUID();
    const refusal = yield* Deferred.make<never, TakeOverRefused>();
    this.#attempt = { id: attempt, refusal };
    const lock = queueForLock(writerLock(this.#id));
    const ask = Effect.sync(() => this.#channel.send({ type: "ask", attempt }));
    yield* lock.granted.pipe(
      Effect.raceFirst(Deferred.await(refusal)),
      Effect.raceFirst(Effect.andThen(ask, Effect.sleep(ASK_AGAIN)).pipe(Effect.forever)),
      Effect.andThen(this.#lane.withPermit(this.#writeWith(lock))),
      // The time limit can end this attempt just after it succeeded.
      Effect.onError(() =>
        Effect.suspend(() => (this.#keeper?.has(lock) ? Effect.void : lock.release)),
      ),
    );
  });

  /**
   * If storage lost the document, this tab has a copy, and another one can have the file. If the
   * tab before had a newer text, it still shows that text and can take over itself.
   */
  readonly #writeWith = Effect.fnUntraced({ self: this }, function* (lock: Lock) {
    const mode = this.#mode;
    const { losses } = this.#connection;
    const isStored = mode.is === "reading" && (yield* mode.shown.reload);
    if (mode.is !== "reading" || this.#mode !== mode) yield* REFUSE_CLOSED;
    const attached = { id: this.#id, loaded: mode.shown.loaded, lock, losses };
    this.#mode = this.#start(attached, isStored);
    this.#publish();
    yield* this.look;
  });
}
