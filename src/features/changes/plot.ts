import {
  textOf,
  type ChangedRow,
  type Difference,
  type Part,
  type Region,
} from "#features/compile";

const WORD = 32;
/** The gaps on both sides of the fact. */
const FACT_MARGINS = 22;

/** One strip of bits. A register with fewer bits than the strip has them at its right end. */
export interface Plot {
  readonly columns: number;
  readonly marks: readonly Mark[];
  /** Whether the change is one of the register, and not of its fields. */
  readonly isWhole: boolean;
}

export interface Mark {
  /** From 1 to `columns`. */
  readonly column: number;
  readonly bits: number;
  readonly isGone: boolean;
}

export function columnsOf(width: number) {
  return Math.max(WORD, width);
}

export function markOf({ msb, lsb, isGone }: Region, columns: number): Mark {
  return { column: columns - msb, bits: msb - lsb + 1, isGone };
}

export function plotOf({ width, differences }: ChangedRow, regions: readonly Region[]): Plot {
  const columns = columnsOf(width);
  return {
    columns,
    marks: regions.map((region) => markOf(region, columns)),
    isWhole: differences.some(({ before, after }) => before < 0 && after < 0),
  };
}

/** The word for a change in the list. The two sides of an access are one thing to the reader. */
export function kindOf({ label }: Pick<Difference, "label">) {
  return label === "SW" || label === "HW" ? "Access" : label;
}

/**
 * The column where a text has room beside the marks, or `undefined`. A quarter of the strip aligns
 * the texts of most rows. The start of the strip and the ends of the marks come after it.
 */
export function factColumn({ columns, marks }: Plot, textWidth: number, stripWidth: number) {
  const pixelsPerBit = stripWidth / columns;
  const need = textWidth + FACT_MARGINS;
  const starts = [
    Math.floor(columns / 4),
    0,
    ...marks.map(({ column, bits }) => column - 1 + bits).toSorted((a, b) => a - b),
  ];
  const start = starts.find((from) => {
    const to = from + Math.ceil(need / pixelsPerBit);
    const isFree = marks.every(({ column, bits }) => column - 1 + bits <= from || column - 1 >= to);
    return (columns - from) * pixelsPerBit >= need && isFree;
  });
  return start === undefined ? undefined : start + 1;
}

const TAIL = 11;

/** A name that keeps its last characters, which tell similar names apart. */
export function middleShort(name: string, room: number, measure: (text: string) => number) {
  if (measure(name) <= room) return name;
  const end = `…${name.slice(-TAIL)}`;
  let start = name.slice(0, -TAIL);
  while (start.length > 3 && measure(start + end) > room) start = start.slice(0, -1);
  return start + end;
}

/** The names keep their ends, because similar names differ there more often. */
function shortened(name: string, length: number) {
  const start = Math.ceil(length / 2) - 1;
  return name.length <= length ? name : `${name.slice(0, start)}…${name.slice(start + 1 - length)}`;
}

/** One line of a text. The longest names get shorter first, and what is no name stays whole. */
export function oneLine(parts: readonly Part[], room: number, measure: (text: string) => number) {
  let line = textOf(parts);
  let length = Math.max(0, ...parts.map(({ text, isName }) => (isName ? text.length : 0)));
  while (length > 3 && measure(line) > room) {
    length -= 1;
    const most = length;
    line = parts.map(({ text, isName }) => (isName ? shortened(text, most) : text)).join("");
  }
  return line;
}
