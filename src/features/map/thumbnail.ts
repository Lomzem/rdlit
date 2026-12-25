import type { Sheet } from "#features/compile";
import { blocksOf, wordsOf, type Word } from "./strip.ts";

const MOST_BARS = 24;
/** So few registers have room for each of their words. */
const FEW = 4;

export interface Bar {
  /** The bits that a bar of a wide register has. */
  readonly bits?: string | undefined;
  /** The first column, the number of columns, and whether software only reads them. */
  readonly blocks: readonly (readonly [column: number, bits: number, isRead: boolean])[];
}

/** A small picture of a map, which is plain data. */
export interface Thumbnail {
  readonly registers: number;
  readonly bars: readonly Bar[];
}

function barOf(sheet: Sheet, node: number, word: Word, bits?: string): Bar {
  const fields = sheet.fields(node);
  const blocks = blocksOf(fields, word).map(({ field, column, bits: count }) => {
    const access = fields[field]?.access;
    return [column, count, access === "read" || access === "none"] as const;
  });
  return { blocks, bits };
}

/** A bar for each word of a register that stands alone, or for the last word of one in a list. */
export function barsOf(sheet: Sheet, node: number, isAlone: boolean) {
  const words = wordsOf(sheet.width(node), sheet.isMsb0(node));
  const shown = isAlone ? words : words.slice(-1);
  return shown.map((word) => {
    const { low, bits } = word;
    return barOf(sheet, node, word, shown.length > 1 ? `${low + bits - 1}–${low}` : undefined);
  });
}

export function thumbnailOf(sheet: Sheet): Thumbnail {
  const registers = Array.from({ length: sheet.size }, (_, node) => node).filter((node) =>
    sheet.isRegister(node),
  );
  const count = Math.min(MOST_BARS, registers.length);
  const sample = Array.from({ length: count }, (_, index) =>
    registers.slice(Math.floor((index * registers.length) / count)).slice(0, 1),
  ).flat();
  const bars = sample.flatMap((node) => barsOf(sheet, node, registers.length <= FEW));
  return { registers: registers.length, bars };
}
