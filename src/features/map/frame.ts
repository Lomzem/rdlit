import type { RowHeights } from "./rows.ts";

/** The sizes of the map that depend on the window. The style sheet has the widths. */
export interface Frame {
  readonly phone: boolean;
  /** The declaration stands below the field table. */
  readonly stacked: boolean;
  readonly heights: RowHeights;
  readonly strip: number;
  readonly fieldRow: number;
  readonly nameSize: number;
  readonly nameMargin: number;
  readonly labelSize: number;
  /** What the chevron, the whole address and the gaps take from the name of an open register. */
  readonly openMargin: number;
}

const DESKTOP: RowHeights = { folder: 43, register: 42, word: 46, hit: 22, branch: 54 };
const PHONE: RowHeights = { folder: 36, register: 66, word: 46, hit: 22, branch: 62 };

/** `split` means that the source stands beside the map. */
export function frameOf(width: number, height: number, split: boolean): Frame {
  if (width < 720) {
    return {
      phone: true,
      stacked: true,
      heights: PHONE,
      strip: 130,
      fieldRow: 38,
      nameSize: 14,
      nameMargin: 64,
      labelSize: 12,
      openMargin: 150,
    };
  }
  const isNarrow = width <= 1160 || split;
  return {
    phone: false,
    stacked: width < 960,
    heights: DESKTOP,
    strip: height <= 600 ? 82 : 90,
    fieldRow: 32,
    nameSize: isNarrow ? 14 : 15,
    nameMargin: split ? 68 : 100,
    labelSize: isNarrow ? 12 : 13,
    openMargin: split ? 118 : 148,
  };
}

const MOST_ROWS = 10;
const LEAST_ROWS = 4;

/** The field rows that show at once. More of them scroll. */
export function shownFields(count: number) {
  return Math.max(LEAST_ROWS, Math.min(MOST_ROWS, count));
}

/** The height of the open register below its bar. */
export function formHeight(frame: Frame, fields: number, words: number, lines: number) {
  if (frame.phone) return 7 + 30 + frame.fieldRow * fields + 10 + lines * 20 + 10;
  const rows = shownFields(fields) + (words - 1) + 2;
  return 12 + (frame.stacked ? 2 * rows * frame.fieldRow + 4 : rows * frame.fieldRow);
}
