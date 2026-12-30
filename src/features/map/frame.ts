import type { RowHeights } from "./rows.ts";

/** The sizes of the map that depend on the window. The style sheet has the widths. */
export interface Frame {
  readonly phone: boolean;
  readonly heights: RowHeights;
  readonly strip: number;
  readonly nameSize: number;
  /** The type size of the name of an open register. */
  readonly openSize: number;
  readonly nameMargin: number;
  /** What each container around a register takes from its name. */
  readonly indent: number;
  readonly labelSize: number;
  /** The type size in the table of fields. */
  readonly fieldSize: number;
}

const DESKTOP: RowHeights = { folder: 43, register: 52, word: 28, ruler: 18, hit: 22, branch: 54 };
const PHONE: RowHeights = { folder: 36, register: 74, word: 28, ruler: 18, hit: 22, branch: 64 };

const SHORT_WINDOW = 600;

/** `split` means that the source stands beside the map, and `open` that a register shows its form. */
export function frameOf(width: number, height: number, split: boolean, open: boolean): Frame {
  if (width < 720) {
    return {
      phone: true,
      heights: PHONE,
      strip: 130,
      nameSize: 14,
      openSize: 23,
      nameMargin: 64,
      indent: 12,
      labelSize: 12,
      fieldSize: 12,
    };
  }
  const isNarrow = width <= 1160 || split;
  const stacked = width < 960;
  const shortStrip = stacked && open ? 71 : 82;
  return {
    phone: false,
    heights: DESKTOP,
    strip: height <= SHORT_WINDOW ? shortStrip : 90,
    nameSize: isNarrow ? 14 : 15,
    openSize: isNarrow ? 24 : 29,
    nameMargin: split ? 68 : 100,
    indent: 19,
    labelSize: isNarrow ? 12 : 13,
    fieldSize: isNarrow ? 14 : 15,
  };
}
