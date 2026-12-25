import { ChangeSet, type ChangeDesc } from "@codemirror/state";
import type { Change, Update } from "#features/documents";
import type { Span } from "./sheet.ts";

const LINE_BREAK = "\n";

/** Where a part of the text is after some edits: what is left of it, or `undefined`. */
export function moved({ from, to }: Span, changes: readonly Change[]): Span | undefined {
  let place = { from, to };
  for (const { from: start, to: end, insert } of changes) {
    const shift = insert.length - (end - start);
    const isBefore = end <= place.from;
    const isInside = end <= place.to && start < place.to;
    const first = isBefore ? place.from + shift : place.from;
    place = {
      from: !isBefore && start < place.from ? start + insert.length : first,
      to: isBefore || isInside ? place.to + shift : Math.min(place.to, start),
    };
    if (place.from >= place.to) return undefined;
  }
  return place;
}

/** The changes come one after the other, so each has its place in the text of the ones before it. */
export function withChanges(text: string, changes: readonly Change[]) {
  return changes.reduce(
    (before, { from, to, insert }) => before.slice(0, from) + insert + before.slice(to),
    text,
  );
}

/** The edits since the text of the shown map. They move its ranges to where they are now. */
export class Drift {
  #later: Update[] = [];
  #changes: Change[] = [];
  #moves: ChangeDesc;

  constructor(length: number) {
    this.#moves = ChangeSet.empty(length);
  }

  #add(changes: readonly Change[]) {
    this.#changes.push(...changes);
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
    this.#changes = [];
    for (const { changes } of this.#later) this.#add(changes);
  }

  /** From the compiled text to the current one. Text that an edit put there stays outside. */
  toText(position: number, side: -1 | 1 = 1) {
    return this.#moves.mapPos(Math.min(position, this.#moves.length), side);
  }

  /**
   * What is left of a part of the compiled text, or `undefined` if that is nothing. It follows each
   * edit, because the sum of them does not tell which new text stands inside.
   */
  spanInText(span: Span): Span | undefined {
    return moved(span, this.#changes);
  }

  /** From the current text to the compiled one. */
  toSheet(position: number, side: -1 | 1 = 1) {
    return this.#moves.invertedDesc.mapPos(Math.min(position, this.#moves.newLength), side);
  }
}
