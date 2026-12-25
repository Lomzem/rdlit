/** The heights of the rows in pixels. */
export interface Heights {
  readonly row: number;
  /** The button for the changes that break nothing, with the space above it. */
  readonly group: number;
}

export interface ListInput {
  readonly heights: Heights;
  /** The changed registers, and how many at their start have a breaking change. */
  readonly size: number;
  readonly breaking: number;
  /** Whether the list shows the rows after the button. */
  readonly showsOthers: boolean;
  /** The row that shows its details, or -1. */
  readonly open: number;
  readonly detailsHeight: number;
}

/** The places in the list. Without breaking rows, or with nothing else, there is no button. */
export class ChangeList {
  readonly #input: ListInput;
  /** The place of the button, or -1. */
  readonly group: number;
  readonly length: number;

  constructor(input: ListInput) {
    this.#input = input;
    const { size, breaking, showsOthers } = input;
    const hasGroup = breaking > 0 && breaking < size;
    this.group = hasGroup ? breaking : -1;
    this.length = hasGroup ? breaking + 1 + (showsOthers ? size - breaking : 0) : size;
  }

  /** The changed register at a place, or -1 for the button. */
  rowAt(place: number) {
    if (place === this.group) return -1;
    return this.group >= 0 && place > this.group ? place - 1 : place;
  }

  /** The place of a changed register. One that the button hides has the place of the button. */
  placeOf(row: number) {
    if (this.group < 0 || row < this.group) return row;
    return this.#input.showsOthers ? row + 1 : this.group;
  }

  top(place: number) {
    const { heights, open, detailsHeight } = this.#input;
    const group = this.group >= 0 && place > this.group ? heights.group - heights.row : 0;
    const isBelow = open >= 0 && place > this.placeOf(open);
    return place * heights.row + group + (isBelow ? detailsHeight : 0);
  }

  bottom(place: number) {
    return this.top(place + 1);
  }

  get height() {
    return this.top(this.length);
  }

  /** The place at a distance from the top. */
  at(offset: number) {
    let [low, high] = [0, Math.max(0, this.length - 1)];
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (this.top(middle) <= offset) low = middle;
      else high = middle - 1;
    }
    return low;
  }
}
