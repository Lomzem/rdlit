import { Effect } from "effect";
import { recent, remove, type Summary } from "#features/documents";
import { sweepThumbnails } from "./thumbnails.ts";

/** The documents that the browser stores, the last opened one first. */
export class RecentFiles {
  files = $state.raw<readonly Summary[]>([]);
  /** The document with unsaved work that the user wants to remove. */
  asked = $state.raw<Summary>();
  /** The document that a tab has open, so that it stays. */
  inUse = $state.raw<Summary>();

  /** Another tab can change the list while this one is hidden. */
  readonly refresh = Effect.map(recent, (all) => {
    this.files = all;
    sweepThumbnails(new Set<string>(all.map(({ id }) => id)));
  }).pipe(Effect.ignore);

  remove(file: Summary) {
    this.inUse = undefined;
    if (file.edited) this.asked = file;
    else this.#erase(file);
  }

  discard() {
    if (this.asked) this.#erase(this.asked);
  }

  keep() {
    this.asked = undefined;
    this.inUse = undefined;
  }

  #erase(file: Summary) {
    this.asked = undefined;
    const erase = Effect.catchTag(remove(file.id), "InUse", () =>
      Effect.sync(() => (this.inUse = file)),
    );
    Effect.runFork(Effect.andThen(Effect.ignore(erase), this.refresh));
  }
}
