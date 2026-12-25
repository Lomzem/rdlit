import { Effect } from "effect";
import type { Connection } from "./database.ts";
import { StorageError, type StorageReason } from "./errors.ts";
import { replayAll } from "./history.ts";
import { load, loadAfter, type DocumentId, type Loaded } from "./journal.ts";
import type { StorageState } from "./keeper.ts";
import { contentOf, difference, type Change } from "./text.ts";

/** Everything that only a tab that reads along has. Makes memory equal to storage. */
export class Reader {
  readonly #id: DocumentId;
  readonly #connection: Connection;
  readonly #changed: (changes: readonly Change[]) => void;
  #loaded: Loaded;
  #failure: StorageReason | undefined;
  #isFree = false;
  /** The newest revision that a writer stored, as far as this tab heard. */
  #toldRevision = 0;

  constructor(
    id: DocumentId,
    loaded: Loaded,
    connection: Connection,
    changed: (changes: readonly Change[]) => void,
  ) {
    this.#id = id;
    this.#loaded = loaded;
    this.#connection = connection;
    this.#changed = changed;
  }

  get loaded() {
    return this.#loaded;
  }

  get storage(): StorageState {
    return this.#failure ? { state: "stale", reason: this.#failure } : { state: "saved" };
  }

  get storedRevision() {
    return this.#failure ? 0 : this.#loaded.history.revision;
  }

  readonly conflict = undefined;
  readonly unread = undefined;

  get isFree() {
    return this.#isFree;
  }

  set isFree(isFree: boolean) {
    if (isFree === this.#isFree) return;
    this.#isFree = isFree;
    this.#changed([]);
  }

  hear(revision: number) {
    this.#toldRevision = Math.max(this.#toldRevision, revision);
  }

  /** Reads what the writer stored. */
  readonly follow = Effect.gen({ self: this }, function* () {
    const entries = yield* this.#connection.use((database) =>
      loadAfter(database, this.#id, this.#loaded),
    );
    const moves = entries && replayAll(this.#loaded.history, entries);
    if (moves) {
      this.#fail(undefined);
      for (const { history, changes } of moves) this.#show({ ...this.#loaded, history }, changes);
    } else if (!(yield* this.reload)) yield* new StorageError({ reason: "gone" });
  }).pipe(Effect.tapError(({ reason }) => Effect.sync(() => this.#fail(reason))));

  /** Returns whether storage has the document. If it lost a newer text, this tab must not go on. */
  readonly reload = Effect.gen({ self: this }, function* () {
    const loaded = yield* this.#connection.use((database) => load(database, this.#id));
    const before = this.#loaded.history;
    if (loaded === undefined && before.revision >= this.#toldRevision) return false;
    if (loaded === undefined) return yield* new StorageError({ reason: "gone" });
    const isSame = before.revision === loaded.history.revision;
    const now = contentOf(loaded.history.text);
    this.#failure = undefined;
    this.#show(loaded, isSame ? [] : difference(contentOf(before.text), now));
    return true;
  });

  #show(loaded: Loaded, changes: readonly Change[]) {
    this.#loaded = loaded;
    this.#changed(changes);
  }

  #fail(reason: StorageReason | undefined) {
    if (reason === this.#failure) return;
    this.#failure = reason;
    this.#changed([]);
  }
}
