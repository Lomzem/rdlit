import { Effect, Semaphore } from "effect";
import type { Connection } from "./database.ts";
import { allOrNothing, claimFile, UNCLAIMED, type Attached, type Claim } from "./identity.ts";
import { StorageError, type StorageReason } from "./errors.ts";
import { trim, type Entry, type Move } from "./history.ts";
import { store, versionAfter, type DocumentId, type FileState, type Loaded } from "./journal.ts";
import { identifying, lockNow, writerLock, type Lock } from "./tabs.ts";
import type { Change } from "./text.ts";

const ENTRIES_BEFORE_SNAPSHOT = 512;
const UNITS_BEFORE_SNAPSHOT = 4 * 1024 * 1024;

/**
 * Whether browser storage holds every edit. `unsaved` edits stay in memory and are retried. A
 * reading tab is `stale` while it cannot read what the writer stores.
 */
export type StorageState =
  | { readonly state: "saved" }
  | { readonly state: "saving" }
  | { readonly state: "unsaved"; readonly reason: StorageReason }
  | { readonly state: "stale"; readonly reason: StorageReason };

/**
 * What storage knows about the file of the document. Only a `known` file is stored without a look
 * for other documents that have it.
 * - `fresh`: nothing. The document did not change either, so an older document can replace it.
 * - `loose`: nothing, or nothing certain any more.
 * - `claimed`: the next store makes the file known. Until then the other documents stay locked.
 * - `released`: this tab stores nothing any more.
 */
export type Identity =
  | { readonly is: "known" | "fresh" | "released" }
  | { readonly is: "loose" | "claimed"; readonly claim: Claim };

export const KNOWN: Identity = { is: "known" };
export const FRESH: Identity = { is: "fresh" };
export const LOOSE: Identity = { is: "loose", claim: UNCLAIMED };
/** Only while this tab holds the lock for identifying, and storage has no document of the file. */
export const NEW: Identity = { is: "claimed", claim: UNCLAIMED };

interface Listener {
  readonly changed: (changes: readonly Change[]) => void;
  readonly stored: () => void;
  /** Continues an older document of the file. Returns whether nothing is left to store here. */
  readonly join: Effect.Effect<boolean, StorageError>;
}

function unitsOf(entry: Entry) {
  if (entry.act !== "edit") return 0;
  return entry.splices.reduce(
    (sum, { removed, inserted }) => sum + removed.length + inserted.length,
    0,
  );
}

/**
 * Everything that only the writer of a document has. Makes storage equal to memory while this tab
 * holds the writer lock. A new document, which no other tab can know, gets its lock with the first
 * store.
 */
export class Keeper {
  readonly #id: DocumentId;
  readonly #connection: Connection;
  readonly #listener: Listener;
  readonly #storing = Semaphore.makeUnsafe(1);
  readonly #opened = Date.now();
  #lock: Lock | undefined;
  #identity: Identity;
  #loaded: Loaded;
  #storedFile: FileState | undefined;
  #storedRevision: number;
  readonly #entries: Entry[] = [];
  #units = 0;
  #failure: StorageReason | undefined;
  #diskChanged = false;

  constructor(
    { id, loaded, lock }: Omit<Attached, "channel">,
    identity: Identity,
    connection: Connection,
    listener: Listener,
  ) {
    this.#id = id;
    this.#loaded = loaded;
    this.#storedRevision = identity === KNOWN ? loaded.history.revision : 0;
    this.#lock = lock;
    this.#identity = identity;
    this.#connection = connection;
    this.#listener = listener;
  }

  get loaded() {
    return this.#loaded;
  }

  get storage(): StorageState {
    if (this.#holds(this.#loaded)) return { state: "saved" };
    return this.#failure ? { state: "unsaved", reason: this.#failure } : { state: "saving" };
  }

  /** Whether storage has this text and this file, or newer ones. */
  #holds({ history, file }: Loaded) {
    const { version = -1 } = this.#storedFile ?? {};
    const isNewer = this.#storedRevision >= history.revision && version >= file.version;
    return this.#identity.is === "known" && isNewer;
  }

  /** Storage holds the edits up to this revision, and none while it is in doubt. */
  get storedRevision() {
    return this.#storedRevision;
  }

  get isFresh() {
    return this.#identity.is === "fresh";
  }

  get isLoose() {
    return this.isFresh || this.#identity.is === "loose";
  }

  /** Whether the disk had a text at the last look that this document does not know. */
  get diskChanged() {
    return this.#diskChanged;
  }

  set diskChanged(changed: boolean) {
    if (changed === this.#diskChanged) return;
    this.#diskChanged = changed;
    this.#listener.changed([]);
  }

  record({ history, entry, changes }: Move) {
    if (changes.length === 0) return;
    this.#loaded = { ...this.#loaded, history };
    this.#entries.push(entry);
    this.#units += unitsOf(entry);
    this.touch();
    this.#listener.changed(changes);
  }

  changeFile(change: Partial<Omit<FileState, "version">>) {
    const { file } = this.#loaded;
    const version = versionAfter(file.version);
    this.#loaded = { ...this.#loaded, file: { ...file, ...change, version } };
    this.touch();
    this.#listener.changed([]);
  }

  /** Locks the other documents of a file, or returns nothing if storage does not tell them. */
  claim(handle: FileSystemFileHandle) {
    const claim = claimFile(this.#connection, this.#id, { name: handle.name, handle });
    return allOrNothing(Effect.andThen(identifying, claim)).pipe(
      Effect.catchTag("StorageError", () => Effect.succeed(undefined)),
    );
  }

  /**
   * Waits for a running turn, which has the claim to the file that the document leaves. A claimed
   * file is stored in the same turn, while the caller still has the lock for identifying.
   */
  moveTo(file: Omit<FileState, "version" | "bom">, claim: Claim | undefined) {
    return this.whileIdle(
      Effect.suspend(() => {
        this.changeFile(file);
        this.#setIdentity(claim ? { is: "claimed", claim } : LOOSE);
        return claim ? Effect.ignore(this.#told(this.#store)) : Effect.void;
      }),
    );
  }

  /** The storage may no longer hold what it acknowledged, and another document can have the file. */
  doubt() {
    this.#storedRevision = 0;
    if (!this.isFresh) this.#setIdentity(LOOSE);
  }

  /** Runs while no turn runs. */
  readonly whileIdle = <A, E>(run: Effect.Effect<A, E>) => this.#storing.withPermit(run);

  release() {
    this.#setIdentity({ is: "released" });
    this.#lock?.release();
    this.#lock = undefined;
  }

  /**
   * Stores everything that memory holds at the call. A save or a loss of the storage in the
   * meantime can need another turn.
   */
  readonly flush = Effect.suspend(() => {
    const now = this.#loaded;
    return Effect.whileLoop({
      while: () => !this.#holds(now) && !this.#hasLeft,
      body: () => this.#turn(this.isLoose),
      step: () => undefined,
    });
  });

  /** One attempt that does nothing if it needs the lock for identifying, which a save can have. */
  readonly storeKnown = Effect.suspend(() => Effect.ignore(this.#turn(false)));

  get #hasLeft() {
    return this.#identity.is === "released" && this.#entries.length === 0;
  }

  /**
   * Gets the lock for identifying before it waits, so that a store never waits for that lock. The
   * lock covers the store too, because other tabs do not know the file of this document before.
   */
  #turn(isIdentifying: boolean) {
    const work: Effect.Effect<void, StorageError> = Effect.suspend(() => {
      if (this.#hasLeft || this.#holds(this.#loaded)) return Effect.void;
      if (this.#identity.is === "released") {
        return Effect.fail(new StorageError({ reason: this.#failure ?? "gone" }));
      }
      if (!this.isLoose) return this.#store;
      if (!isIdentifying) return Effect.void;
      return Effect.andThen(this.isFresh ? this.#continueOlder : this.#claimFile, work);
    });
    // A document that closes interrupts its attempt, and its last view must still have the result.
    const turn = this.whileIdle(Effect.uninterruptible(this.#told(work)));
    return isIdentifying ? Effect.scoped(Effect.andThen(this.#told(identifying), turn)) : turn;
  }

  #told<A, R>(attempt: Effect.Effect<A, StorageError, R>) {
    return Effect.tapError(attempt, ({ reason }) => Effect.sync(() => this.fail(reason)));
  }

  readonly #continueOlder = Effect.suspend(() =>
    Effect.map(Effect.interruptible(this.#listener.join), (isDone) => {
      if (!this.isFresh) return;
      // Without a change, nobody misses this document.
      if (isDone) this.#storedFile = this.#loaded.file;
      this.#identity = isDone ? KNOWN : LOOSE;
    }),
  );

  /** One file has one document. If another tab has its document open, this one has no file. */
  readonly #claimFile = Effect.suspend(() => {
    const { file } = this.#loaded;
    if (this.#identity.is === "loose") this.#identity.claim.release();
    return claimFile(this.#connection, this.#id, file).pipe(
      Effect.catchTag("InUse", () => Effect.succeed(undefined)),
      Effect.map((claim) => {
        if (!claim) this.changeFile({ handle: undefined });
        this.#setIdentity({ is: "claimed", claim: claim ?? UNCLAIMED });
      }),
    );
  });

  readonly #store = Effect.gen({ self: this }, function* () {
    this.#lock ??= yield* lockNow(writerLock(this.#id));
    if (this.#lock === undefined) yield* new StorageError({ reason: "blocked" });
    const { stored } = this.#loaded;
    const compact =
      this.#loaded.history.revision - stored.seq >= ENTRIES_BEFORE_SNAPSHOT ||
      this.#units >= UNITS_BEFORE_SNAPSHOT;
    if (compact) this.#loaded = { ...this.#loaded, history: trim(this.#loaded.history) };
    const { history, file } = this.#loaded;
    const identity = this.#identity;
    const unsaved = {
      id: this.#id,
      opened: this.#opened,
      history,
      file,
      fileChanged: this.#storedFile !== file,
      entries: compact ? [] : [...this.#entries],
      compact,
      displaced: "claim" in identity ? identity.claim.displaced : [],
    };
    const count = this.#entries.length;
    const units = this.#units;
    const next = yield* this.#connection.use((database) => store(database, unsaved, stored));
    this.#loaded = { ...this.#loaded, stored: next };
    this.#entries.splice(0, count);
    if (compact) this.#units -= units;
    if (this.#identity === identity) {
      this.#storedFile = file;
      this.#storedRevision = history.revision;
      this.#setIdentity(KNOWN);
    }
    this.#failure = undefined;
    this.#listener.changed([]);
    this.#listener.stored();
  });

  /** Until the next attempt, the other documents of a claimed file stay locked. */
  fail(reason: StorageReason) {
    if (this.#identity.is === "released") return;
    if (this.#identity.is === "claimed") this.#identity = { ...this.#identity, is: "loose" };
    this.#failure = reason;
    this.#listener.changed([]);
  }

  /** From now on, no older document can replace this one. */
  touch() {
    if (this.isFresh) this.#identity = LOOSE;
  }

  #setIdentity(identity: Identity) {
    if ("claim" in this.#identity) this.#identity.claim.release();
    this.#identity = identity;
  }
}
