import { ChangeSet, MapMode, type ChangeDesc } from "@codemirror/state";
import type { Change, Update } from "#features/document";

const LINE_BREAK = "\n";

/** The edits since the text of the shown map. They move its ranges to where they are now. */
export class Drift {
  #later: Update[] = [];
  #moves: ChangeDesc;

  constructor(length: number) {
    this.#moves = ChangeSet.empty(length);
  }

  #add(changes: readonly Change[]) {
    for (const change of changes) {
      const set = ChangeSet.of(change, this.#moves.newLength, LINE_BREAK);
      this.#moves = this.#moves.composeDesc(set.desc);
    }
  }

  add(update: Update) {
    this.#later.push(update);
    this.#add(update.changes);
  }

  /** The map now shows this revision. */
  settle(revision: number, length: number) {
    this.#later = this.#later.filter(({ view }) => view.revision > revision);
    this.#moves = ChangeSet.empty(length);
    for (const { changes } of this.#later) this.#add(changes);
  }

  /** From the compiled text to the current one, or `undefined` if an edit removed the place. */
  toText(position: number, side: -1 | 1 = 1) {
    if (position > this.#moves.length) return undefined;
    return this.#moves.mapPos(position, side, MapMode.TrackDel) ?? undefined;
  }

  /** From the current text to the compiled one. */
  toSheet(position: number) {
    return this.#moves.invertedDesc.mapPos(Math.min(position, this.#moves.newLength), 1);
  }
}
