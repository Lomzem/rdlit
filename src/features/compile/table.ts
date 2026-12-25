/** What stands outside of a piece of the text that another one replaces. */
export interface Cut {
  readonly from: number;
  readonly to: number;
  /** How much longer the new text is. */
  readonly delta: number;
}

/** The places from `start` to `end`, which others replace. */
export interface Gap {
  readonly start: number;
  readonly end: number;
}

const CHUNK = 4096;

function sharedStart(old: string, now: string, most: number) {
  let at = 0;
  while (at + CHUNK <= most && now.startsWith(old.slice(at, at + CHUNK), at)) at += CHUNK;
  while (at < most && old.charCodeAt(at) === now.charCodeAt(at)) at += 1;
  return at;
}

function sharedEnd(old: string, now: string, most: number) {
  let length = 0;
  const chunk = () => old.slice(old.length - length - CHUNK, old.length - length);
  while (length + CHUNK <= most && now.endsWith(chunk(), now.length - length)) length += CHUNK;
  while (length < most && old.at(-length - 1) === now.at(-length - 1)) length += 1;
  return length;
}

/** The smallest piece of the old text whose replacement gives the new one. */
export function cutBetween(old: string, now: string): Cut {
  const most = Math.min(old.length, now.length);
  const from = sharedStart(old, now, most);
  return {
    from,
    to: old.length - sharedEnd(old, now, most - from),
    delta: now.length - old.length,
  };
}

/** Whether a piece of the text is the same in both texts, but maybe at another place. */
export function isKept({ from, to }: Cut, start: number, end: number) {
  return end <= from || start >= to;
}

/**
 * - `row`: a number of a row, or -1.
 * - `field`: a number of a row in the table of the fields.
 * - `start`, `end`: a place in the text.
 */
type Meaning = "row" | "field" | "start" | "end";

/** The columns whose numbers change with the rows before them or with the text. */
const MEANINGS: Readonly<Record<string, Meaning>> = {
  parent: "row",
  end: "row",
  fieldStart: "field",
  from: "start",
  to: "end",
  typeFrom: "start",
  typeTo: "end",
  placeFrom: "start",
  placeTo: "end",
};

/** How far the numbers of each meaning move. */
export interface Moves {
  readonly row: number;
  readonly field: number;
  readonly cut: Cut;
}

const EMPTY = new Int32Array();

/** Moves the numbers of the rows from `start` to `end`. */
function moveRows(column: Int32Array, distance: number, { start, end }: Gap) {
  if (distance === 0) return;
  for (let at = start; at < end; at += 1) {
    const value = column[at] ?? 0;
    if (value >= 0) column[at] = value + distance;
  }
}

function moveText(column: Int32Array, meaning: "start" | "end", { from, to, delta }: Cut) {
  if (delta === 0) return;
  // Something that ends where a new piece starts stays there, but what starts there moves.
  const least = meaning === "start" || from < to ? to : to + 1;
  for (let at = 0; at < column.length; at += 1) {
    const value = column[at] ?? 0;
    if (value >= least) column[at] = value + delta;
  }
}

/** Rows of numbers with a name for each column. A table does not change, and has no holes. */
export class Table<Name extends string> {
  readonly #columns: ReadonlyMap<string, Int32Array>;
  readonly length: number;

  constructor(columns: ReadonlyMap<string, Int32Array>, length: number) {
    this.#columns = columns;
    this.length = length;
  }

  get(name: Name) {
    return this.#columns.get(name) ?? EMPTY;
  }

  /** The table with the rows of `piece` in the gap. The numbers in `piece` count from its start. */
  splice({ start, end }: Gap, piece: Table<Name>, fieldsBefore: number, by: Moves): Table<Name> {
    const added = start + piece.length;
    const length = this.length - (end - start) + piece.length;
    const columns = new Map<string, Int32Array>();
    for (const [name, old] of this.#columns) {
      const meaning = MEANINGS[name];
      const column = new Int32Array(length);
      const isText = meaning === "start" || meaning === "end";
      column.set(old.subarray(0, start));
      column.set(old.subarray(end), added);
      if (isText) moveText(column, meaning, by.cut);
      column.set(piece.#columns.get(name) ?? EMPTY, start);
      if (meaning && !isText) {
        moveRows(column, by[meaning], { start: added, end: length });
        moveRows(column, meaning === "row" ? start : fieldsBefore, { start, end: added });
      }
      columns.set(name, column);
    }
    return new Table(columns, length);
  }

  /** The same table with other numbers in a column. */
  with(name: Name, column: Int32Array): Table<Name> {
    return new Table(new Map(this.#columns).set(name, column), this.length);
  }
}

/** A table in the making. */
export class Rows<Name extends string> {
  readonly #columns: readonly (readonly [Name, number[]])[];
  length = 0;

  constructor(names: readonly Name[]) {
    this.#columns = names.map((name) => [name, []]);
  }

  /** The number of the new row. */
  add(row: Readonly<Record<Name, number>>) {
    for (const [name, column] of this.#columns) column.push(row[name]);
    this.length += 1;
    return this.length - 1;
  }

  set(name: Name, at: number, value: number) {
    const found = this.#columns.find(([own]) => own === name);
    if (found) found[1][at] = value;
  }

  finish(): Table<Name> {
    const columns = this.#columns.map(([name, list]) => [name, Int32Array.from(list)] as const);
    return new Table(new Map(columns), this.length);
  }
}
