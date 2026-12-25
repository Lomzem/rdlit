import { Cause, Deferred, Duration, Effect, Exit, Latch, Queue, Schedule, Semaphore } from "effect";
import type { Connection } from "./database.ts";
import * as Disk from "./disk.ts";
import {
  Conflict,
  FileError,
  OutOfRange,
  ReadOnly,
  TakeOverRefused,
  type Cancelled,
  type StorageError,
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
import {
  load,
  loadAfter,
  type DocumentId,
  type FileState,
  type Loaded,
  type Version,
} from "./journal.ts";
import { Keeper, type StorageState } from "./keeper.ts";
import { queueForLock, writerLock, type Channel, type Lock, type Message } from "./tabs.ts";
import { contentOf, difference, textOf, type Change } from "./text.ts";

const NOWHERE = -1;
const ASK_AGAIN = "250 millis";
const ANSWER_LIMIT = "5 seconds";
const RETRY = Schedule.exponential("100 millis").pipe(
  Schedule.modifyDelay(({ duration }) =>
    Effect.succeed(Duration.min(duration, Duration.seconds(5))),
  ),
);

export interface View {
  readonly id: DocumentId;
  readonly name: string;
  readonly revision: number;
  /** Browser storage holds the edits up to this revision. A crash cannot lose them. */
  readonly storedRevision: number;
  readonly access: "write" | "read";
  readonly storage: StorageState;
  /** Whether the text has edits that the file on disk does not have. */
  readonly edited: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
}

export interface Update {
  readonly view: View;
  /** Apply these in order, each to the result of the one before. */
  readonly changes: readonly Change[];
}

export interface Document {
  readonly view: () => View;
  readonly text: () => string;
  /** The text of the last known version on disk. */
  readonly base: () => string | undefined;
  /** Calls `listener` before the call that caused the update returns. */
  readonly subscribe: (listener: (update: Update) => void) => () => void;
  /**
   * Applies the changes in order, each to the result of the one before, in UTF-16 units.
   * Consecutive edits with the same group are one undo step.
   */
  readonly edit: (
    changes: readonly Change[],
    group?: string,
  ) => Effect.Effect<void, ReadOnly | OutOfRange>;
  readonly undo: Effect.Effect<void, ReadOnly>;
  readonly redo: Effect.Effect<void, ReadOnly>;
  /** Tries now to store every edit, and succeeds when storage holds them. */
  readonly flush: Effect.Effect<void, StorageError>;
  /** Makes this tab the writer after the current writer stored its edits. */
  readonly takeOver: Effect.Effect<void, TakeOverRefused | StorageError>;
  /**
   * Writes the text to the file on disk. Pass a conflict to replace the version that it holds.
   * Pass "elsewhere" to let the user choose another file, which becomes the file of this document.
   * A document without a file always asks. Call it from a click or a key press.
   */
  readonly save: (
    choice?: Conflict | "elsewhere",
  ) => Effect.Effect<"written" | "downloaded", ReadOnly | Conflict | FileError | Cancelled>;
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

function versionWith({ base, writing }: FileState, hash: string) {
  return [base, writing].find((version) => version?.hash === hash);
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

function askBeforeClosing(event: BeforeUnloadEvent) {
  event.preventDefault();
}

export class LiveDocument implements Document {
  readonly #id: DocumentId;
  readonly #connection: Connection;
  readonly #channel: Channel;
  readonly #tab = crypto.randomUUID();
  /** Held while the writer changes or while the file on disk is written. */
  readonly #owning = Semaphore.makeUnsafe(1);
  readonly #taking = Semaphore.makeUnsafe(1);
  readonly #unstored = Latch.makeUnsafe();
  readonly #listeners = new Set<(update: Update) => void>();
  #loaded: Loaded;
  #writer: Keeper | undefined;
  #handingOver = false;
  #edited = false;
  #refusal: Deferred.Deferred<never, TakeOverRefused> | undefined;

  constructor(id: DocumentId, loaded: Loaded, connection: Connection, channel: Channel) {
    this.#id = id;
    this.#connection = connection;
    this.#channel = channel;
    this.#loaded = loaded;
  }

  readonly view = (): View => {
    const { history, file } = this.#now;
    const access = this.#accepting ? "write" : "read";
    return {
      id: this.#id,
      name: file.name,
      revision: history.revision,
      storedRevision: this.#writer?.storedRevision ?? history.revision,
      access,
      storage: this.#writer?.state ?? { state: "saved" },
      edited: positionOf(history) !== (file.base?.position ?? 0),
      canUndo: access === "write" && history.undo !== undefined,
      canRedo: access === "write" && history.redo !== undefined,
    };
  };

  readonly text = () => contentOf(this.#now.history.text);

  readonly base = () => {
    const { base } = this.#now.file;
    return base && contentOf(base.text);
  };

  readonly subscribe = (listener: (update: Update) => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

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

  readonly flush = Effect.suspend(() => this.#writer?.flush ?? Effect.void);

  readonly takeOver = this.#taking
    .withPermit(Effect.suspend(() => (this.#writer ? Effect.void : this.#becomeWriter)))
    .pipe(
      Effect.timeoutOrElse({
        duration: ANSWER_LIMIT,
        orElse: () => Effect.fail(new TakeOverRefused({ reason: "no-answer" })),
      }),
    );

  readonly save = (choice?: Conflict | "elsewhere") => this.#owning.withPermit(this.#save(choice));

  get file() {
    return this.#now.file;
  }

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

  readonly answerTabs = Effect.suspend(() => Queue.take(this.#channel.inbox)).pipe(
    Effect.flatMap((message) => this.#receive(message)),
    Effect.forever,
  );

  readonly close = Effect.suspend(() => Effect.ignore(this.flush)).pipe(
    Effect.andThen(
      Effect.sync(() => {
        this.#writer?.release();
        this.#writer = undefined;
        this.#publish();
        this.#listeners.clear();
      }),
    ),
  );

  /** Shows that storage does not work before the first attempt to store. */
  fail(reason: StorageReason) {
    this.#writer?.fail(reason);
  }

  lose() {
    this.#writer?.doubt();
    this.#publish();
  }

  get #now() {
    return this.#writer?.loaded ?? this.#loaded;
  }

  get #accepting() {
    return this.#writer !== undefined && !this.#handingOver;
  }

  /** Makes this tab the writer. A new document has no lock yet. */
  own(lock?: Lock) {
    this.#writer = new Keeper(this.#id, this.#loaded, lock, this.#connection, {
      changed: () => this.#publish(),
      stored: () => this.#channel.send({ type: "stored" }),
    });
    this.#unstored.openUnsafe();
  }

  #publish(changes: readonly Change[] = []) {
    const view = this.view();
    if (view.storage.state === "saved") {
      this.#unstored.closeUnsafe();
      removeEventListener("beforeunload", askBeforeClosing);
    } else {
      this.#unstored.openUnsafe();
      addEventListener("beforeunload", askBeforeClosing);
    }
    for (const listener of this.#listeners) {
      const exit = Effect.runSyncExit(Effect.sync(() => listener({ view, changes })));
      if (Exit.isFailure(exit)) reportError(Cause.squash(exit.cause));
    }
  }

  #record(move: Move) {
    if (move.changes.length === 0) return;
    this.#writer?.record(move);
    this.#edited = true;
    this.#publish(move.changes);
  }

  #changeFile(file: FileState) {
    this.#writer?.changeFile(file);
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

  #adopt({ content, bom, hash }: Disk.DiskText) {
    const { history, file } = this.#now;
    const known = versionWith(file, hash);
    if (known) {
      if (known !== file.base) this.#changeFile({ ...file, base: known, writing: undefined });
      return;
    }
    if (this.view().edited) return;
    const move = edit(history, difference(contentOf(history.text), content), undefined);
    if (move) this.#record(move);
    const { text } = this.#now.history;
    const base = { hash, position: positionOf(this.#now.history), text };
    this.#changeFile({ ...file, bom, base, writing: undefined });
  }

  readonly #save = Effect.fnUntraced({ self: this }, function* (choice?: Conflict | "elsewhere") {
    if (!this.#writer) return yield* new ReadOnly();
    const { file, history } = this.#now;
    // A picker can empty the file that the user chooses, so the text must be ready before.
    const { bytes, hash } = yield* Disk.encode(contentOf(history.text), file.bom);
    const mine = { hash, position: positionOf(history), text: history.text };
    const accepted = choice === "elsewhere" ? undefined : choice;
    const known = choice === "elsewhere" ? undefined : file.handle;
    const handle = known ?? (yield* Disk.pickTarget(file.name));
    if (known) {
      yield* Disk.requireWrite(known);
      while (!(yield* this.#replace(known, mine, bytes, accepted)));
    } else if (handle) yield* this.#replaceChosen(handle, mine, bytes);
    else yield* Disk.download(bytes, file.name);
    const { name } = handle ?? file;
    this.#changeFile({ name, bom: file.bom, handle, base: mine });
    return handle ? "written" : "downloaded";
  });

  readonly #replace = Effect.fnUntraced(
    { self: this },
    function* (
      handle: FileSystemFileHandle,
      mine: Version,
      bytes: Uint8Array<ArrayBuffer>,
      accepted: Conflict | undefined,
    ) {
      const { file } = this.#now;
      const disk = yield* Disk.readHandle(handle);
      if (disk.hash === mine.hash) return true;
      const known = versionWith(file, disk.hash);
      if (known === undefined && disk.hash !== accepted?.theirHash) {
        return yield* new Conflict({
          mine: contentOf(mine.text),
          theirs: disk.content,
          theirHash: disk.hash,
        });
      }
      const theirs = { hash: disk.hash, position: NOWHERE, text: textOf(disk.content) };
      yield* this.#intend({ ...file, base: known ?? theirs, writing: mine });
      return yield* Disk.replaceFile(handle, bytes, disk.stamp);
    },
  );

  /** The choice in the dialog covers what the file holds then, but no later version. */
  readonly #replaceChosen = Effect.fnUntraced(
    { self: this },
    function* (chosen: FileSystemFileHandle, mine: Version, bytes: Uint8Array<ArrayBuffer>) {
      const stamp = yield* Disk.readStamp(chosen);
      // The user can choose the file that this document already has.
      yield* this.#intend({ ...this.#now.file, writing: mine });
      if (yield* Disk.replaceFile(chosen, bytes, stamp)) return;
      yield* new FileError({ reason: "changed" });
    },
  );

  /** Lets a reopened document recognize the file after a crash during the save. */
  #intend(file: FileState) {
    this.#changeFile(file);
    return Effect.ignore(this.flush);
  }

  readonly #receive = Effect.fnUntraced({ self: this }, function* (message: Message) {
    if (message.type === "stored") {
      yield* this.#follow.pipe(Effect.retry(RETRY), Effect.forkScoped);
    } else if (message.type === "ask") {
      yield* this.#handOver(message.tab).pipe(Effect.forkScoped);
    } else if (message.tab === this.#tab && this.#refusal) {
      yield* Deferred.fail(this.#refusal, new TakeOverRefused({ reason: message.reason }));
    }
  });

  readonly #follow = this.#owning.withPermit(
    Effect.suspend(() => (this.#writer ? Effect.void : this.#catchUp)),
  );

  readonly #catchUp = Effect.gen({ self: this }, function* () {
    const { history, file } = this.#loaded;
    const after = yield* this.#connection.use((database) =>
      loadAfter(database, this.#id, history.revision),
    );
    const moves = replayAll(history, after.entries);
    const isBehind =
      after.start > history.revision ||
      after.baseHash !== file.base?.hash ||
      after.name !== file.name;
    if (moves === undefined || isBehind) yield* this.#reload;
    else this.#showAll(moves);
  });

  #showAll(moves: readonly Move[]) {
    for (const move of moves) {
      this.#loaded = { ...this.#loaded, history: move.history };
      this.#publish(move.changes);
    }
  }

  readonly #reload = Effect.gen({ self: this }, function* () {
    const loaded = yield* this.#connection.use((database) => load(database, this.#id));
    if (loaded === undefined) return;
    const before = this.#loaded.history;
    this.#loaded = loaded;
    const same = before.revision === loaded.history.revision;
    this.#publish(same ? [] : difference(contentOf(before.text), contentOf(loaded.history.text)));
  });

  #handOver(tab: string) {
    return this.#owning.withPermit(
      Effect.suspend(() => {
        const writer = this.#writer;
        if (writer === undefined) return Effect.void;
        this.#handingOver = true;
        this.#publish();
        return writer.flush.pipe(
          Effect.match({
            onSuccess: () => {
              this.#loaded = writer.loaded;
              this.#writer = undefined;
              writer.release();
            },
            onFailure: ({ reason }) => this.#channel.send({ type: "refuse", tab, reason }),
          }),
          Effect.andThen(
            Effect.sync(() => {
              this.#handingOver = false;
              this.#publish();
            }),
          ),
        );
      }),
    );
  }

  readonly #becomeWriter = Effect.gen({ self: this }, function* () {
    const refusal = yield* Deferred.make<never, TakeOverRefused>();
    this.#refusal = refusal;
    const lock = queueForLock(writerLock(this.#id));
    const ask = Effect.sync(() => this.#channel.send({ type: "ask", tab: this.#tab }));
    yield* lock.granted.pipe(
      Effect.raceFirst(Deferred.await(refusal)),
      Effect.raceFirst(Effect.andThen(ask, Effect.sleep(ASK_AGAIN)).pipe(Effect.forever)),
      Effect.andThen(this.#owning.withPermit(this.#ownWith(lock))),
      Effect.onError(() => Effect.sync(lock.release)),
    );
  });

  #ownWith(lock: Lock) {
    return Effect.map(this.#reload, () => {
      this.own(lock);
      this.#publish();
    });
  }
}
