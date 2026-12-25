import { Effect, Semaphore } from "effect";
import type { Connection } from "./database.ts";
import type { Attached } from "./identity.ts";
import { StorageError, type Conflict, type FileReason, type StorageReason } from "./errors.ts";
import { trim, type Entry, type Move } from "./history.ts";
import {
  store,
  versionAfter,
  type DocumentId,
  type FileState,
  type Loaded,
  type Version,
} from "./journal.ts";
import { lockNow, writerLock, type Lock } from "./tabs.ts";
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

/** Why nobody knows yet what the file holds. */
export type Unread = "reading" | FileReason;

interface Listener {
  readonly changed: (changes: readonly Change[]) => void;
  readonly stored: (revision: number) => void;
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
  /**
   * What storage knows about the file of the document. Each change of a `known` document is stored
   * without a look at the others. Another one can have the file of a `loose` document. This tab
   * stores nothing for a `released` one.
   */
  #identity: "known" | "loose" | "released";
  #isTouched: boolean;
  #loaded: Loaded;
  /** Whether storage knows when the document opened. No edit depends on it. */
  #isListed = false;
  #storedVersion: number;
  #storedRevision: number;
  /** How often storage was lost when the last store began. */
  #lossesAtStore: number;
  readonly #entries: Entry[] = [];
  #units = 0;
  #failure: StorageReason | undefined;
  #conflict: Conflict | undefined;
  #unread: Unread | undefined;
  #news = 0;
  /** What a save without an answer wrote after all. The file can hold it until the next look. */
  late: Version | undefined;

  constructor(
    { id, loaded, lock, losses }: Omit<Attached, "channel">,
    isKnown: boolean,
    connection: Connection,
    listener: Listener,
  ) {
    this.#id = id;
    this.#loaded = loaded;
    this.#storedVersion = isKnown ? loaded.file.version : -1;
    this.#storedRevision = isKnown ? loaded.history.revision : 0;
    this.#lossesAtStore = losses;
    this.#lock = lock;
    this.#identity = isKnown ? "known" : "loose";
    this.#isTouched = loaded.history.revision > 0;
    // The file of a new document was just read.
    this.#unread = isKnown && loaded.file.handle ? "reading" : undefined;
    this.#connection = connection;
    this.#listener = listener;
  }

  get loaded() {
    return this.#loaded;
  }

  get storage(): StorageState {
    if (this.holds(this.#loaded) || this.isBlank) return { state: "saved" };
    return this.#failure ? { state: "unsaved", reason: this.#failure } : { state: "saving" };
  }

  /** Whether storage has this text and this file, or newer ones. */
  holds({ history, file }: Loaded) {
    const hasText = this.#storedRevision >= history.revision;
    return this.isSure && hasText && this.#storedVersion >= file.version;
  }

  /** Storage holds the edits up to this revision, and none while it is in doubt. */
  get storedRevision() {
    return this.isSure ? this.#storedRevision : 0;
  }

  get isLoose() {
    return this.#identity === "loose";
  }

  /** Whether the user did nothing with this document, so that an older one can replace it. */
  get isFresh() {
    return this.isLoose && !this.#isTouched;
  }

  /** Whether this is a new file without a text, which has nothing to store. */
  get isBlank() {
    const { base, handle } = this.#loaded.file;
    return this.isFresh && base === undefined && handle === undefined;
  }

  /** Whether no other document can have the file. */
  get isSure() {
    return this.#identity === "known" && this.#connection.losses === this.#lossesAtStore;
  }

  /** What the last look at the file found, if the document does not know that text. */
  get conflict() {
    return this.#conflict;
  }

  set conflict(conflict: Conflict | undefined) {
    if (conflict?.theirHash === this.#conflict?.theirHash) return;
    this.#conflict = conflict;
    this.#listener.changed([]);
  }

  /** Set while the document shows a text without knowing what the file holds. */
  get unread() {
    return this.#unread;
  }

  /** Grows each time the document learns or changes something about its file. */
  get news() {
    return this.#news;
  }

  set unread(unread: Unread | undefined) {
    this.#news += 1;
    if (unread === this.#unread) return;
    this.#unread = unread;
    this.#listener.changed([]);
  }

  record({ history, entry, changes }: Move) {
    if (changes.length === 0) return;
    this.#loaded = { ...this.#loaded, history, changed: Date.now() };
    this.#entries.push(entry);
    this.#units += unitsOf(entry);
    this.#listener.changed(changes);
  }

  changeFile(change: Partial<Omit<FileState, "version">>) {
    const { file } = this.#loaded;
    const version = versionAfter(file.version);
    this.#news += 1;
    this.#loaded = { ...this.#loaded, file: { ...file, ...change, version } };
    this.#listener.changed([]);
  }

  /** Another tab has the document of the file. */
  loseFile() {
    this.#conflict = undefined;
    this.#unread = undefined;
    this.changeFile({ handle: undefined });
  }

  /** From now on, no older document can replace this one. */
  touch() {
    this.#isTouched = true;
  }

  fail(reason: StorageReason) {
    // Then storage refused only the time when the document opened.
    if (this.holds(this.#loaded)) return;
    this.#failure = reason;
    this.#listener.changed([]);
  }

  /** Runs while no store runs. */
  readonly whileIdle = <A, E>(run: Effect.Effect<A, E>) => this.#storing.withPermit(run);

  has(lock: Lock) {
    return this.#lock === lock;
  }

  readonly release = Effect.suspend(() => {
    const lock = this.#lock;
    this.#identity = "released";
    this.#lock = undefined;
    return lock?.release ?? Effect.void;
  });

  /**
   * Stores what memory holds, unless storage has the `goal` by then. Storage learns who has the file
   * only from a store that comes with the documents that lose it. Without them, this does nothing
   * while the document is loose.
   */
  store(displaced?: readonly DocumentId[], goal = this.#loaded) {
    return this.whileIdle(this.#attempt(displaced, goal));
  }

  /** The claim to the new file covers the store too, so both are one step. */
  moveTo(
    file: Omit<FileState, "version" | "bom">,
    displaced: readonly DocumentId[] | undefined,
  ): Effect.Effect<void> {
    return this.whileIdle(
      Effect.suspend(() => {
        this.#identity = "loose";
        this.#conflict = undefined;
        this.#unread = undefined;
        this.changeFile(file);
        return Effect.ignore(this.#attempt(displaced, this.#loaded));
      }),
    );
  }

  /** A document that closes interrupts its attempt, and its last view must still have the result. */
  #attempt(displaced: readonly DocumentId[] | undefined, goal: Loaded) {
    return Effect.suspend(() => {
      const isDone = (this.holds(goal) && this.#isListed) || this.isBlank;
      const isUnable = this.isLoose && displaced === undefined;
      if (isDone || isUnable || this.#identity === "released") return Effect.void;
      return this.#write(displaced);
    }).pipe(
      Effect.tapError(({ reason }) => Effect.sync(() => this.fail(reason))),
      Effect.uninterruptible,
    );
  }

  readonly #write = Effect.fnUntraced(
    { self: this },
    function* (displaced: readonly DocumentId[] | undefined) {
      const { losses } = this.#connection;
      this.#lock ??= yield* lockNow(writerLock(this.#id));
      if (this.#lock === undefined) yield* new StorageError({ reason: "blocked" });
      const { stored } = this.#loaded;
      const compact =
        this.#loaded.history.revision - stored.seq >= ENTRIES_BEFORE_SNAPSHOT ||
        this.#units >= UNITS_BEFORE_SNAPSHOT;
      if (compact) this.#loaded = { ...this.#loaded, history: trim(this.#loaded.history) };
      const { history, file, changed } = this.#loaded;
      const unsaved = {
        id: this.#id,
        opened: this.#opened,
        history,
        file,
        changed,
        entries: compact ? [] : [...this.#entries],
        compact,
        displaced,
      };
      const count = this.#entries.length;
      const units = this.#units;
      const next = yield* this.#connection.use((database) => store(database, unsaved, stored));
      if (!next) {
        this.#identity = "loose";
        this.#listener.changed([]);
        return;
      }
      this.#loaded = { ...this.#loaded, stored: next };
      this.#entries.splice(0, count);
      if (compact) this.#units -= units;
      this.#lossesAtStore = losses;
      this.#isListed = true;
      this.#storedVersion = file.version;
      this.#storedRevision = history.revision;
      this.#identity = "known";
      this.#failure = undefined;
      this.#listener.changed([]);
      this.#listener.stored(history.revision);
    },
  );
}
