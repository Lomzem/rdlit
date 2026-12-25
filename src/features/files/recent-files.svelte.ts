import { Effect } from "effect";
import { recent, remove, type DocumentId, type Summary } from "#features/documents";
import type { Thumbnail } from "#features/map";
import { sweepThumbnails, thumbnailFor } from "./thumbnails.ts";

export interface RecentFile extends Summary {
  readonly thumbnail: Thumbnail | undefined;
}

/** The documents that the browser stores, the last opened one first. */
export class RecentFiles {
  files = $state.raw<readonly RecentFile[]>([]);
  /** The document with unsaved work that the user wants to remove. */
  asked = $state.raw<RecentFile>();
  /** The document that a tab has open, so that it stays. */
  inUse = $state.raw<RecentFile>();

  /** Another tab can change the list while this one is hidden. */
  readonly refresh = Effect.map(recent, (all) => {
    this.files = all.map((summary) => ({ ...summary, thumbnail: thumbnailFor(summary.id) }));
    sweepThumbnails(new Set<string>(all.map(({ id }) => id)));
  }).pipe(Effect.ignore);

  remove(file: RecentFile) {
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

  #erase(file: RecentFile) {
    this.asked = undefined;
    const erase = Effect.catchTag(remove(file.id), "InUse", () =>
      Effect.sync(() => (this.inUse = file)),
    );
    Effect.runFork(Effect.andThen(Effect.ignore(erase), this.refresh));
  }

  find(id: DocumentId) {
    return this.files.find((file) => file.id === id);
  }
}
