import { Deferred, Duration, Effect, Exit, Latch, Queue, Schedule, Scope, Semaphore } from "effect";
import type { Connection } from "./database.ts";
import * as Disk from "./disk.ts";
import {
  Conflict,
  FileError,
  InUse,
  OutOfRange,
  ReadOnly,
  StorageError,
  TakeOverRefused,
  type Cancelled,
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
import { allOrNothing, attachKnown, claimFile, findKnown, type Attached } from "./identity.ts";
import {
  load,
  loadAfter,
  versionAfter,
  type DocumentId,
  type FileState,
  type Loaded,
  type Version,
} from "./journal.ts";
import { Keeper, type StorageState } from "./keeper.ts";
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
import { contentOf, difference, textOf, type Change } from "./text.ts";
import { Updates } from "./updates.ts";

const NOWHERE = -1;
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

function versionOnDisk({ content, hash }: Pick<Disk.DiskText, "content" | "hash">): Version {
  return { hash, position: NOWHERE, text: textOf(content) };
}

/** The version with the hash of the disk, if only a byte order mark can differ. */
function matching(version: Version | undefined, { content, hash }: Disk.DiskText) {
  if (version === undefined) return undefined;
  const same = version.hash === hash || contentOf(version.text) === content;
  return same ? { ...version, hash } : undefined;
}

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

interface Idle {
  readonly storage: StorageState;
  readonly storedRevision?: number;
}

export class LiveDocument implements Document {
  readonly #sender = crypto.randomUUID();
  #id: DocumentId;
  readonly #connection: Connection;
  #channel: Channel;
  readonly #inbox: Queue.Queue<Message>;
  /** Closes after this document. */
  readonly #links: Scope.Scope;
  /** Held while the writer changes or while a save runs. */
  readonly #owning = Semaphore.makeUnsafe(1);
  /** Held while the file on disk changes, which closing waits for. */
  readonly #replacing = Semaphore.makeUnsafe(1);
  readonly #identifying = Semaphore.makeUnsafe(1);
  readonly #taking = Semaphore.makeUnsafe(1);
  readonly #unstored = Latch.makeUnsafe();
  readonly #news = Latch.makeUnsafe();
  readonly #closed = Latch.makeUnsafe();
  readonly #updates = new Updates<Update>();
  /** The attempts of other tabs to take over that this tab has not answered. */
  readonly #asked = new Set<string>();
  #loaded: Loaded;
  #writer: Keeper | undefined;
  /** What the view shows while this tab does not write. */
  #idle: Idle = { storage: { state: "saved" } };
  #handingOver = false;
  #closing = false;
  #saving = false;
  #isFree = false;
  /** Set until storage knows that no other document has the file. */
  #isUnidentified = false;
  /** The file of a document that opened before it was identified. */
  #original: FileState | undefined;
  #edited = false;
  #diskChanged = false;
  #attempt: { id: string; refusal: Deferred.Deferred<never, TakeOverRefused> } | undefined;

  constructor(
    { id, loaded, channel }: Omit<Attached, "lock">,
    { connection, inbox, scope }: Links,
  ) {
    this.#id = id;
    this.#loaded = loaded;
    this.#channel = channel;
    this.#connection = connection;
    this.#inbox = inbox;
    this.#links = scope;
  }

  readonly view = (): View => {
    const { history, file } = this.#now;
    const access = this.#access;
    const { storage, storedRevision = history.revision } = this.#writer ?? this.#idle;
    return {
      id: this.#id,
      name: file.name,
      revision: history.revision,
      storedRevision,
      access,
      storage,
      edited: positionOf(history) !== (file.base?.position ?? 0),
      diskChanged: access === "write" && this.#diskChanged,
      savesTo: file.handle ? "file" : Disk.saveTarget(),
      canUndo: access === "write" && history.undo !== undefined,
      canRedo: access === "write" && history.redo !== undefined,
    };
  };

  readonly text = () => contentOf(this.#now.history.text);

  readonly base = () => {
    const { base } = this.#now.file;
    return base && contentOf(base.text);
  };

  readonly subscribe = (listener: (update: Update) => void) => this.#updates.subscribe(listener);

  readonly edit = Effect.fnUntraced(
    { self: this },
    function* (changes: readonly Change[], group?: string) {
      if (!this.#accepting) yield* new ReadOnly();
      const move = edit(this.#now.history, changes, group);
      if (move) this.#record(move);
      else yield* new OutOfRange();
    },
  );

  readonly undo = this.#travel(undoLast);
  readonly redo = this.#travel(redoLast);

  readonly flush: Effect.Effect<void, StorageError> = Effect.suspend(() => {
    const { storage } = this.#idle;
    if (this.#writer) return this.#isUnidentified ? this.#identified : this.#writer.flush;
    return storage.state === "unsaved" ? Effect.fail(new StorageError(storage)) : Effect.void;
  });

  readonly takeOver = this.#taking
    .withPermit(Effect.suspend(() => (this.#writer ? Effect.void : this.#becomeWriter)))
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
    this.#owning.withPermit(
      Effect.suspend(() => {
        this.#saving = true;
        return this.#save(choice);
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            this.#saving = false;
          }),
        ),
      ),
    );

  /** Adopts a version that another program wrote, unless the text has edits. */
  readonly refresh = Effect.suspend(() => {
    const { handle } = this.#now.file;
    if (!handle || !this.#accepting) return Effect.void;
    const adopt = Effect.map(Disk.readHandle(handle), (disk) => this.#adopt(disk));
    return Effect.when(Effect.ignore(adopt), Disk.mayRead(handle));
  });

  readonly keepStoring = Effect.forever(
    Effect.andThen(
      this.#unstored.await,
      Effect.suspend(() => this.flush).pipe(
        Effect.retry(RETRY),
        Effect.andThen(Effect.suspend(() => (this.#edited ? askToPersist : Effect.void))),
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
        Effect.tapError(({ reason }) => Effect.sync(() => this.#rest({ state: "stale", reason }))),
        Effect.retry(RETRY),
      ),
    ),
  );

  /** The browser sends no event when a writer goes away. */
  readonly watchWriter = Effect.forever(
    Effect.andThen(
      Effect.sleep(LOOK_AGAIN),
      Effect.suspend(() => (this.#writer ? Effect.void : Effect.ignore(this.#look))),
    ),
  );

  /** No edit comes in any more, while the last ones are still on their way to storage. */
  stop() {
    this.#closing = true;
    this.#isFree = false;
    this.#closed.openUnsafe();
    this.#publish();
  }

  readonly close = Effect.suspend(() => {
    if (!this.#closing) this.stop();
    return this.#replacing.withPermit(
      Effect.andThen(
        Effect.ignore(this.flush),
        Effect.sync(() => this.#end()),
      ),
    );
  });

  /** Stores a new document while this tab still holds the lock for identifying. */
  readonly introduce = Effect.suspend(() => this.#writer?.flush ?? Effect.void).pipe(
    Effect.tap(() =>
      Effect.sync(() => {
        this.#isUnidentified = false;
      }),
    ),
  );

  /** Shows that storage does not work before the first attempt to store. */
  fail(reason: StorageReason) {
    this.#writer?.fail(reason);
  }

  lose() {
    this.#writer?.doubt();
    this.#news.openUnsafe();
    this.#publish();
  }

  get #now() {
    return this.#writer?.loaded ?? this.#loaded;
  }

  get #access() {
    if (this.#accepting) return "write";
    return this.#isFree ? "free" : "read";
  }

  get #accepting() {
    return this.#writer !== undefined && !this.#handingOver && !this.#closing;
  }

  /** Until `introduce` or a flush succeeds, another document can turn out to have the file. */
  identifyLater() {
    this.#isUnidentified = true;
    this.#original = this.#now.file;
  }

  /** Makes this tab the writer. A new document has no lock yet. */
  own(lock?: Lock) {
    this.#writer = new Keeper(this.#id, this.#loaded, lock, this.#connection, {
      changed: () => this.#publish(),
      stored: () => this.#channel.send({ type: "stored" }),
    });
    this.#isFree = false;
    this.#unstored.openUnsafe();
  }

  #end() {
    const writer = this.#writer;
    if (writer) {
      this.#loaded = writer.loaded;
      this.#idle = { storage: writer.storage, storedRevision: writer.storedRevision };
      this.#writer = undefined;
      writer.release();
    }
    this.#publish();
  }

  #rest(storage: StorageState) {
    const { storage: before } = this.#idle;
    this.#idle = { storage };
    if (!this.#writer && before.state !== storage.state) this.#publish();
  }

  /** Each document has its own listener, so that one cannot remove the question of another. */
  readonly #askBeforeClosing = (event: BeforeUnloadEvent) => event.preventDefault();

  #publish(changes: readonly Change[] = []) {
    const view = this.view();
    if (this.#writer && view.storage.state !== "saved") {
      this.#unstored.openUnsafe();
      addEventListener("beforeunload", this.#askBeforeClosing);
    } else {
      this.#unstored.closeUnsafe();
      removeEventListener("beforeunload", this.#askBeforeClosing);
    }
    this.#updates.publish({ view, changes });
  }

  readonly #look = Effect.gen({ self: this }, function* () {
    const isFree = !(yield* isWritten(this.#id));
    if (this.#writer || this.#closing || isFree === this.#isFree) return;
    this.#isFree = isFree;
    this.#publish();
  });

  /** Finds out which document has the file, which was not possible before. */
  readonly #identified = this.#identifying.withPermit(
    Effect.gen({ self: this }, function* () {
      yield* identifying;
      if (!this.#isUnidentified || !this.#writer) return;
      if (yield* this.#findOlder()) return;
      const { file } = this.#now;
      this.#writer?.dropClaim();
      yield* claimFile(this.#connection, this.#id, file).pipe(
        Effect.map((claim) => (this.#writer ? this.#writer.claim(claim) : claim.release())),
        Effect.catchTag("InUse", () =>
          Effect.sync(() => {
            if (this.#now.file.handle === file.handle) this.#changeFile({ handle: undefined });
          }),
        ),
        Effect.uninterruptible,
      );
      yield* this.introduce;
    }).pipe(
      Effect.scoped,
      Effect.tapError(({ reason }) => Effect.sync(() => this.fail(reason))),
    ),
  );

  get #isUntouched() {
    const { history, file } = this.#now;
    return history.revision === 0 && file === this.#original && !this.#saving;
  }

  /** Without edits this document gives way to an older one. Returns whether it did. */
  readonly #findOlder = Effect.fnUntraced({ self: this }, function* () {
    if (!this.#isUntouched) return false;
    const [older] = yield* findKnown(this.#connection, this.#now.file);
    if (older === undefined || older === this.#id) return false;
    if (this.#closing) return true;
    const links = yield* Scope.fork(this.#links);
    const attached = yield* attachKnown(this.#connection, older, this.#inbox).pipe(
      Scope.provide(links),
      Effect.catchTags({
        NotFound: () => Effect.succeed(undefined),
        StorageError: (error) =>
          error.reason === "damaged" ? Effect.succeed(undefined) : Effect.fail(error),
      }),
    );
    if (attached && this.#isUntouched && !this.#closing) {
      this.#become(attached);
      yield* Effect.forkIn(this.refresh, links);
      return true;
    }
    yield* Scope.close(links, Exit.void);
    return this.#closing;
  });

  #become({ id, channel, loaded, lock }: Attached) {
    const before = this.text();
    this.#writer?.release();
    this.#writer = undefined;
    this.#isUnidentified = false;
    this.#id = id;
    this.#channel = channel;
    this.#loaded = loaded;
    if (lock) this.own(lock);
    this.#news.openUnsafe();
    this.#publish(difference(before, this.text()));
  }

  #record(move: Move) {
    if (move.changes.length === 0) return;
    this.#writer?.record(move);
    this.#edited = true;
    this.#publish(move.changes);
  }

  #changeFile(change: Partial<FileState>) {
    const { file } = this.#now;
    this.#writer?.changeFile({ ...file, ...change, version: versionAfter(file.version) });
    this.#publish();
  }

  #travel(move: typeof undoLast) {
    return Effect.suspend(() => {
      if (!this.#accepting) return Effect.fail(new ReadOnly());
      const moved = move(this.#now.history);
      if (moved) this.#record(moved);
      return Effect.void;
    });
  }

  /** A crash can leave either version of a save on disk. The first read of the file tells which. */
  #settle(disk: Disk.DiskText) {
    const { file } = this.#now;
    if (file.writing === undefined) return;
    const base = matching(file.writing, disk) ?? file.base;
    this.#changeFile({ base, writing: undefined });
  }

  /** An empty file has no text to lose, so the text of the document only counts as unsaved. */
  #recognize(disk: Disk.DiskText) {
    this.#settle(disk);
    const { history, file } = this.#now;
    const isEmpty = disk.content === "";
    const known = matching(file.base, disk) ?? (isEmpty ? versionOnDisk(disk) : undefined);
    const diskChanged = !known && disk.content !== contentOf(history.text);
    if (diskChanged !== this.#diskChanged) {
      this.#diskChanged = diskChanged;
      this.#publish();
    }
    return { known, bom: disk.bom || (isEmpty && file.bom) };
  }

  #adopt(disk: Disk.DiskText) {
    if (!this.#accepting || this.#saving) return;
    const { known, bom } = this.#recognize(disk);
    const { history, file } = this.#now;
    const { hash } = disk;
    if (known) {
      if (hash !== file.base?.hash) this.#changeFile({ bom, base: known });
      return;
    }
    if (this.view().edited) return;
    const move = edit(history, difference(contentOf(history.text), disk.content), undefined);
    this.#diskChanged = false;
    if (move) this.#record(move);
    const { text } = this.#now.history;
    const base = { hash, position: positionOf(this.#now.history), text };
    this.#changeFile({ bom, base });
  }

  readonly #save = Effect.fnUntraced({ self: this }, function* (choice?: Conflict | "elsewhere") {
    if (!this.#accepting) return yield* new ReadOnly();
    const { file, history } = this.#now;
    const mine = { position: positionOf(history), text: history.text };
    if (file.handle && choice !== "elsewhere") {
      yield* Disk.requireWrite(file.handle);
      yield* this.#onDisk(this.#replaceOwn(file.handle, mine, choice));
      return "written";
    }
    // The save dialog empties the file that the user chooses, so the text must be ready before.
    const { bytes, hash } = yield* Disk.encode(contentOf(mine.text), file.bom);
    const next = { ...mine, hash };
    const saved = yield* Effect.uninterruptible(
      Effect.gen({ self: this }, function* () {
        const chosen = yield* Disk.pickTarget(file.name);
        return chosen && (yield* this.#saveChosen(chosen, next, bytes));
      }),
    );
    if (saved) return saved;
    if (!this.#accepting) return yield* new ReadOnly();
    yield* Disk.download(bytes, file.name);
    this.#changeFile({ handle: undefined, base: next, writing: undefined });
    return "downloaded";
  });

  /** The save dialog of Chromium emptied the file, so a refusal would leave it without a text. */
  readonly #saveChosen = Effect.fnUntraced(
    { self: this },
    function* (chosen: FileSystemFileHandle, next: Version, bytes: Uint8Array<ArrayBuffer>) {
      const stamp = yield* Disk.readStamp(chosen);
      const isEmpty = stamp.size === 0;
      if (isEmpty && (yield* Disk.isSameFile(chosen, this.#now.file.handle))) {
        const { hash } = yield* Disk.encode("", false);
        this.#changeFile({ base: versionOnDisk({ content: "", hash }) });
      }
      const replace = Disk.replaceFile(chosen, bytes, stamp).pipe(
        Effect.mapError(({ reason }) => new FileError({ reason, emptied: isEmpty })),
        Effect.filterOrFail(Boolean, () => new FileError({ reason: "changed" })),
      );
      const refusal = yield* this.#onDisk(this.#replaceChosen(chosen, next, replace)).pipe(
        Effect.as(undefined),
        Effect.catchTag(["InUse", "ReadOnly"], Effect.succeed),
      );
      if (!refusal) return "written" as const;
      if (!isEmpty) return yield* refusal;
      yield* replace;
      return "copied" as const;
    },
    Effect.ensuring(tellEveryone({ type: "disk", from: this.#sender })),
  );

  readonly #replace = Effect.fnUntraced(
    { self: this },
    function* (
      handle: FileSystemFileHandle,
      mine: Omit<Version, "hash">,
      accepted: Conflict | undefined,
    ) {
      const disk = yield* Disk.readHandle(handle);
      const { known, bom } = this.#recognize(disk);
      const { content, stamp } = disk;
      const text = contentOf(mine.text);
      if (content === text) {
        this.#changeFile({ bom: disk.bom, base: { ...mine, hash: disk.hash } });
        return true;
      }
      const base = known ?? (accepted?.theirHash === disk.hash && versionOnDisk(disk));
      if (!base) return yield* new Conflict({ mine: text, theirs: content, theirHash: disk.hash });
      const { bytes, hash } = yield* Disk.encode(text, bom);
      const next = { ...mine, hash };
      const intention = { bom, base, writing: next };
      const done = yield* this.#write(intention, Disk.replaceFile(handle, bytes, stamp));
      if (!done) return false;
      this.#diskChanged = false;
      this.#changeFile({ bom, base: next, writing: undefined });
      return true;
    },
    Effect.uninterruptible,
  );

  /** Closing waits for a file that changes. After the document closed, no file changes. */
  #onDisk<E>(change: Effect.Effect<void, E>): Effect.Effect<void, E | ReadOnly> {
    return this.#replacing.withPermit(
      Effect.suspend((): Effect.Effect<void, E | ReadOnly> =>
        this.#accepting ? change : Effect.fail(new ReadOnly()),
      ),
    );
  }

  readonly #replaceOwn = Effect.fnUntraced(
    { self: this },
    function* (
      handle: FileSystemFileHandle,
      mine: Omit<Version, "hash">,
      accepted: Conflict | undefined,
    ) {
      if (this.#isUnidentified) yield* Effect.ignore(this.flush);
      if (this.#now.file.handle !== handle) yield* new InUse();
      while (!(yield* this.#replace(handle, mine, accepted)));
    },
  );

  /** The choice in the dialog covers what the file holds then, but no later version. */
  readonly #replaceChosen = Effect.fnUntraced(
    { self: this },
    function* (
      chosen: FileSystemFileHandle,
      next: Version,
      replace: Effect.Effect<boolean, FileError>,
    ) {
      if (this.#isUnidentified) yield* Effect.ignore(this.flush);
      yield* Effect.scoped(
        Effect.gen({ self: this }, function* () {
          const claim = yield* this.#claimChosen(chosen);
          const release = Effect.sync(() => claim?.release());
          yield* this.#write({ writing: next }, replace).pipe(Effect.onError(() => release));
          this.#isUnidentified = true;
          if (claim) this.#writer?.claim(claim);
          this.#diskChanged = false;
          this.#changeFile({ name: chosen.name, handle: chosen, base: next, writing: undefined });
          if (claim) yield* Effect.ignore(this.introduce);
        }),
      );
      yield* Effect.ignore(this.flush);
    },
    Effect.uninterruptible,
  );

  /** Without storage nobody knows the other documents, so the claim comes with the first store. */
  #claimChosen(handle: FileSystemFileHandle) {
    const claim = claimFile(this.#connection, this.#id, { name: handle.name, handle });
    return allOrNothing(Effect.andThen(identifying, claim)).pipe(
      Effect.catchTag("StorageError", () => Effect.succeed(undefined)),
    );
  }

  /** Stores the intention first, so that a reopened document knows the file after a crash. */
  #write(intention: Partial<FileState>, replace: Effect.Effect<boolean, FileError>) {
    const { bom, base, writing } = this.#now.file;
    const forget = Effect.sync(() => this.#changeFile({ bom, base, writing }));
    this.#changeFile(intention);
    return Effect.suspend(() => (this.#isUnidentified ? Effect.void : this.flush)).pipe(
      Effect.ignore,
      Effect.andThen(replace),
      Effect.tap((done) => (done ? Effect.void : forget)),
      Effect.onError(() => forget),
    );
  }

  readonly #receive = Effect.fnUntraced({ self: this }, function* (message: Message) {
    if (message.type === "stored") {
      this.#news.openUnsafe();
    } else if (message.type === "disk") {
      if (message.from === this.#sender) return;
      yield* Effect.forkScoped(this.#owning.withPermit(this.refresh));
    } else if (message.type === "ask") {
      const isAnswering = this.#asked.size > 0;
      this.#asked.add(message.attempt);
      if (!isAnswering) yield* Effect.forkScoped(this.#handOver);
    } else if (message.attempt === this.#attempt?.id) {
      yield* Deferred.fail(this.#attempt.refusal, new TakeOverRefused({ reason: message.reason }));
    }
  });

  readonly #follow = this.#owning.withPermit(
    Effect.suspend(() => (this.#writer ? Effect.void : this.#catchUp)),
  );

  readonly #catchUp = Effect.gen({ self: this }, function* () {
    const { history } = this.#loaded;
    const entries = yield* this.#connection.use((database) =>
      loadAfter(database, this.#id, this.#loaded),
    );
    const moves = entries && replayAll(history, entries);
    if (moves) this.#showAll(moves);
    else if (!(yield* this.#reload)) yield* new StorageError({ reason: "gone" });
    this.#rest({ state: "saved" });
  });

  #showAll(moves: readonly Move[]) {
    for (const move of moves) {
      this.#loaded = { ...this.#loaded, history: move.history };
      this.#publish(move.changes);
    }
  }

  /** Returns whether storage has the document. */
  readonly #reload = Effect.gen({ self: this }, function* () {
    const loaded = yield* this.#connection.use((database) => load(database, this.#id));
    if (loaded === undefined) return false;
    const before = this.#loaded.history;
    this.#loaded = loaded;
    const same = before.revision === loaded.history.revision;
    this.#publish(same ? [] : difference(contentOf(before.text), contentOf(loaded.history.text)));
    return true;
  });

  /** Lets go only while a tab still waits, so an attempt that ended changes nothing. */
  readonly #handOver = this.#owning.withPermit(
    Effect.gen({ self: this }, function* () {
      const isAsked = yield* isAwaited(this.#id);
      const writer = this.#writer;
      if (writer === undefined || !isAsked) return;
      this.#handingOver = true;
      this.#publish();
      yield* this.flush;
      if (!(yield* isAwaited(this.#id))) return;
      this.#loaded = writer.loaded;
      this.#idle = { storage: { state: "saved" } };
      this.#writer = undefined;
      writer.release();
    }).pipe(
      Effect.catch(({ reason }) =>
        Effect.sync(() => {
          for (const attempt of this.#asked)
            this.#channel.send({ type: "refuse", attempt, reason });
        }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          this.#asked.clear();
          this.#handingOver = false;
          this.#publish();
        }),
      ),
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
      Effect.andThen(this.#owning.withPermit(this.#ownWith(lock))),
      // The time limit can end this attempt just after it succeeded.
      Effect.onError(() => Effect.sync(() => this.#writer ?? lock.release())),
    );
  });

  /** If storage lost the document, this tab has the last copy and stores it again. */
  #ownWith(lock: Lock) {
    return Effect.flatMap(this.#reload, () => {
      if (this.#closing) return Effect.fail(new TakeOverRefused({ reason: "closed" }));
      this.own(lock);
      this.#publish();
      return Effect.void;
    });
  }
}
