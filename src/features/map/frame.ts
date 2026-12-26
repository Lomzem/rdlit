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
  /** The type size of the name of an open register. */
  readonly openSize: number;
  readonly nameMargin: number;
  /** What each container around a register takes from its name. */
  readonly indent: number;
  readonly labelSize: number;
  /** The type size in the table of fields. */
  readonly fieldSize: number;
  /** What the chevron, the whole address and the gaps take from the name of an open register. */
  readonly openMargin: number;
}

const DESKTOP: RowHeights = { folder: 43, register: 42, word: 28, ruler: 18, hit: 22, branch: 54 };
const PHONE: RowHeights = { folder: 36, register: 66, word: 28, ruler: 18, hit: 22, branch: 64 };

const SHORT_WINDOW = 600;

/** `split` means that the source stands beside the map, and `open` that a register shows its form. */
export function frameOf(width: number, height: number, split: boolean, open: boolean): Frame {
  if (width < 720) {
    return {
      phone: true,
      stacked: true,
      heights: PHONE,
      strip: 130,
      fieldRow: 38,
      nameSize: 14,
      openSize: 14,
      nameMargin: 64,
      indent: 12,
      labelSize: 12,
      fieldSize: 12,
      openMargin: 152,
    };
  }
  const isNarrow = width <= 1160 || split;
  const stacked = width < 960;
  const shortStrip = stacked && open ? 71 : 82;
  return {
    phone: false,
    stacked,
    heights: DESKTOP,
    strip: height <= SHORT_WINDOW ? shortStrip : 90,
    fieldRow: 32,
    nameSize: isNarrow ? 14 : 15,
    openSize: split ? 14 : 15,
    nameMargin: split ? 68 : 100,
    indent: 19,
    labelSize: isNarrow ? 12 : 13,
    fieldSize: width <= 1160 ? 13 : 14,
    openMargin: split ? 128 : 145,
  };
}

const MOST_ROWS = 10;
const LEAST_ROWS = 4;

/** The field rows that show at once. More of them scroll. */
export function shownFields(count: number) {
  return Math.max(LEAST_ROWS, Math.min(MOST_ROWS, count));
}

/**
 * The rows of the properties. Those of a field have one more for its enum. The form of an enum has the
 * description too, one row for the name, its values, and one for the actions.
 */
export function panelRows(of: "register" | "field" | { readonly values: number }) {
  if (typeof of === "object") return Math.min(MOST_ROWS, of.values) + 3;
  return of === "field" ? 4 : 3;
}

interface Form {
  readonly fields: number;
  readonly words: number;
  /** The lines of the declaration. */
  readonly lines: number;
  readonly panel: number;
}

/** The height of the declaration below the fields on a phone. */
export function phoneDeclaration(lines: number) {
  return lines * 20 + 10;
}

/** The height of the open register below its bar. */
export function formHeight(frame: Frame, { fields, words, lines, panel }: Form) {
  if (frame.phone) {
    return 8 + 30 + frame.fieldRow * (fields + panel) + 44 + phoneDeclaration(lines);
  }
  const rows = (shownFields(fields) + (words - 1) + 2) * frame.fieldRow;
  return 12 + rows + panel * frame.fieldRow + (frame.stacked ? rows + 4 : 0);
}
