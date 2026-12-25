import type { Change } from "#features/documents";
import { hunksOf, type Hunk } from "./hunks.ts";

/** The differences between the text and the version on disk, and what the user takes of it. */
export class Comparison {
  readonly hunks: readonly Hunk[];
  readonly time: Date | undefined;
  #taken = $state.raw<ReadonlySet<Hunk>>(new Set());

  constructor(mine: string, theirs: string, time: Date | undefined) {
    this.hunks = hunksOf(mine, theirs);
    this.time = time;
  }

  isTaken(hunk: Hunk) {
    return this.#taken.has(hunk);
  }

  take(hunk: Hunk, isTaken: boolean) {
    this.#taken = new Set(this.hunks.filter((one) => (one === hunk ? isTaken : this.isTaken(one))));
  }

  get changes(): readonly Change[] {
    return this.hunks.filter((hunk) => this.isTaken(hunk)).flatMap(({ changes }) => changes);
  }
}
