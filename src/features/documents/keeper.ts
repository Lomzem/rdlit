import { Effect, Semaphore } from "effect";
import type { Connection } from "./database.ts";
import type { Claim } from "./identity.ts";
import { StorageError, type StorageReason } from "./errors.ts";
import { trim, type Entry, type Move } from "./history.ts";
import { store, type DocumentId, type FileState, type Loaded } from "./journal.ts";
import { lockNow, writerLock, type Lock } from "./tabs.ts";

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

interface Listener {
  readonly changed: () => void;
  readonly stored: () => void;
}

function unitsOf(entry: Entry) {
  if (entry.act !== "edit") return 0;
  return entry.splices.reduce(
    (sum, { removed, inserted }) => sum + removed.length + inserted.length,
    0,
  );
}

/**
 * Makes storage equal to memory. Stores only while this tab holds the writer lock. A new document,
 * which no other tab can know, gets its lock with the first store.
 */
export class Keeper {
  readonly #id: DocumentId;
  readonly #connection: Connection;
  readonly #listener: Listener;
  readonly #storing = Semaphore.makeUnsafe(1);
  readonly #opened = Date.now();
  #lock: Lock | undefined;
  #claim: Claim | undefined;
  #loaded: Loaded;
  readonly #entries: Entry[] = [];
  #units = 0;
  #losses = 0;
  #lossesChecked = 0;
  #fileChanged = true;
  #failure: StorageReason | undefined;

  constructor(
    id: DocumentId,
    loaded: Loaded,
    lock: Lock | undefined,
    connection: Connection,
    listener: Listener,
  ) {
    this.#id = id;
    this.#loaded = loaded;
    this.#lock = lock;
    this.#connection = connection;
    this.#listener = listener;
  }

  get loaded() {
    return this.#loaded;
  }

  get storage(): StorageState {
    if (this.#lossesChecked === this.#losses && this.#entries.length === 0 && !this.#fileChanged) {
      return { state: "saved" };
    }
    return this.#failure ? { state: "unsaved", reason: this.#failure } : { state: "saving" };
  }

  /** Storage holds the edits up to this revision, and none while it is in doubt. */
  get storedRevision() {
    if (this.#lossesChecked !== this.#losses) return 0;
    const [oldest] = this.#entries;
    return oldest ? oldest.seq - 1 : this.#loaded.history.revision;
  }

  record({ history, entry }: Move) {
    this.#loaded = { ...this.#loaded, history };
    this.#entries.push(entry);
    this.#units += unitsOf(entry);
  }

  changeFile(file: FileState) {
    this.#loaded = { ...this.#loaded, file };
    this.#fileChanged = true;
  }

  /** The other documents of the file stay locked until storage knows that this one has it. */
  claim(claim: Claim) {
    this.dropClaim();
    this.#claim = claim;
    this.#fileChanged = true;
  }

  /** The storage may no longer hold what it acknowledged. */
  doubt() {
    this.#losses += 1;
  }

  release() {
    this.dropClaim();
    this.#lock?.release();
    this.#lock = undefined;
  }

  dropClaim() {
    this.#claim?.release();
    this.#claim = undefined;
  }

  /** One attempt to store everything that memory holds now. */
  readonly flush = this.#storing.withPermit(
    Effect.suspend(() => (this.storage.state === "saved" ? Effect.void : this.#store)),
  );

  readonly #store = Effect.gen({ self: this }, function* () {
    this.#lock ??= yield* lockNow(writerLock(this.#id));
    if (this.#lock === undefined) yield* new StorageError({ reason: "blocked" });
    const { stored } = this.#loaded;
    const compact =
      this.#loaded.history.revision - stored.seq >= ENTRIES_BEFORE_SNAPSHOT ||
      this.#units >= UNITS_BEFORE_SNAPSHOT;
    if (compact) this.#loaded = { ...this.#loaded, history: trim(this.#loaded.history) };
    const { history, file } = this.#loaded;
    const unsaved = {
      id: this.#id,
      opened: this.#opened,
      history,
      file,
      fileChanged: this.#fileChanged,
      entries: compact ? [] : [...this.#entries],
      compact,
      displaced: this.#claim?.displaced ?? [],
    };
    const count = this.#entries.length;
    const [units, losses, claim] = [this.#units, this.#losses, this.#claim];
    const next = yield* this.#connection.use((database) => store(database, unsaved, stored));
    this.#loaded = { ...this.#loaded, stored: next };
    this.#entries.splice(0, count);
    if (compact) this.#units -= units;
    this.#fileChanged = this.#loaded.file !== file;
    this.#lossesChecked = losses;
    if (this.#claim === claim) this.dropClaim();
    this.#failure = undefined;
    this.#listener.changed();
    this.#listener.stored();
  }).pipe(
    Effect.tapError(({ reason }) => Effect.sync(() => this.fail(reason))),
    // An interrupted transaction would leave its result unknown.
    Effect.uninterruptible,
  );

  fail(reason: StorageReason) {
    this.#failure = reason;
    this.#listener.changed();
  }
}
