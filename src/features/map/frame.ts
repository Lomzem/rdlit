import type { RowHeights } from "./rows.ts";

/** The sizes of the map that depend on the window. The style sheet has the widths. */
export interface Frame {
  readonly phone: boolean;
  /** The declaration stands below the field table. */
  readonly stacked: boolean;
  readonly heights: RowHeights;
  readonly strip: number;
  readonly fieldRow: number;
  /** The line height of the declaration `<pre>` in pixels. */
  readonly sourceRow: number;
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
      sourceRow: 20,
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
    sourceRow: 24,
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
export function shownFields(count: number, hasPanel = false) {
  if (hasPanel) return Math.min(MOST_ROWS, Math.max(1, count));
  return Math.max(LEAST_ROWS, Math.min(MOST_ROWS, count));
}

export type PanelSpec =
  | { readonly kind: "register" }
  | { readonly kind: "field"; readonly hasMoves: boolean }
  | { readonly kind: "enum"; readonly values: number; readonly hasMoves: boolean };

export interface PanelMetrics {
  /** Total height of the docked Inspector in pixels, including its vertical margins. */
  readonly height: number;
  /** Visible rows inside the enum values scroll container. */
  readonly enumRows: number;
}

/**
 * Exact pixel height of the Docked Properties Inspector.
 *
 * Chrome (margins 6+6, borders 2+1, bottom padding 6, body top padding 4) = 25px,
 * plus header strip (28px desktop / 34px phone) = 53px desktop / 59px phone.
 * Enum well adds: margins 4+4, borders 1+1, padding 4+4 = 18px, plus actions row
 * (margin-top 4 + height 29 desktop / 35 phone) = 51px desktop / 57px phone,
 * plus `shownValues * enumRowHeight` (30px desktop / 34px phone).
 */
export function panelMetrics(frame: Frame, spec: PanelSpec | undefined): PanelMetrics {
  if (!spec) return { height: 0, enumRows: 0 };
  const chrome = frame.phone ? 59 : 53;
  if (spec.kind === "register") {
    return { height: chrome + 2 * frame.fieldRow, enumRows: 0 };
  }
  const baseRows = 3 + Number(spec.hasMoves);
  if (spec.kind === "field") {
    return { height: chrome + baseRows * frame.fieldRow, enumRows: 0 };
  }
  const enumRows = Math.min(MOST_ROWS, spec.values);
  const enumWellChrome = frame.phone ? 57 : 51;
  const enumRowHeight = frame.phone ? 34 : 30;
  return {
    height: chrome + baseRows * frame.fieldRow + enumWellChrome + enumRows * enumRowHeight,
    enumRows,
  };
}

interface Form {
  readonly fields: number;
  readonly words: number;
  /** The lines of the declaration. */
  readonly lines: number;
  readonly panel: PanelSpec | undefined;
}

/** The height of the declaration below the fields on a phone (6px top margin + 2px border + 12px padding). */
export function phoneDeclaration(lines: number) {
  return lines * 20 + 20;
}

/** Top padding (7) + bottom padding (8) + bottom border (1) of `.form`. */
const FORM_CHROME = 16;
/** Footer extra height above `fieldRow` on desktop (`32 + 6 = 38px`). */
const FOOTER_EXTRA = 6;
/** Gap between table column and stacked declaration on `720px <= width < 960px`. */
const STACKED_GAP = 8;

/** The height of the open register below its bar. */
export function formHeight(frame: Frame, { fields, words, lines, panel }: Form) {
  const { height: panelHeight } = panelMetrics(frame, panel);
  if (frame.phone) {
    return FORM_CHROME + 30 + frame.fieldRow * fields + panelHeight + 44 + phoneDeclaration(lines);
  }
  const shown = shownFields(fields, panel !== undefined);
  const tableHeight = (shown + (words - 1) + 2) * frame.fieldRow + FOOTER_EXTRA + panelHeight;
  if (!frame.stacked) return FORM_CHROME + tableHeight;
  const declHeight = (shownFields(fields, false) + (words - 1) + 2) * frame.fieldRow;
  return FORM_CHROME + tableHeight + STACKED_GAP + declHeight;
}
