import type { RowHeights } from "./rows.ts";

/** The sizes of the map that depend on the window. The style sheet has the widths. */
export interface Frame {
  readonly phone: boolean;
  readonly widePanel: boolean;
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
      widePanel: false,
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
    widePanel: !stacked && !split,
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
const DECLARATION_ROWS = 4;

/** The field rows that show at once. More of them scroll. */
export function shownFields(count: number, besideDeclaration = false) {
  return Math.max(besideDeclaration ? DECLARATION_ROWS : 0, Math.min(MOST_ROWS, count));
}

export type PanelSpec =
  | { readonly kind: "register" }
  | { readonly kind: "field"; readonly hasMoves: boolean }
  | { readonly kind: "enum"; readonly values: number; readonly hasMoves: boolean };

export interface PanelMetrics {
  readonly columns: boolean;
  /** Total height of the docked Inspector in pixels, including its vertical margins. */
  readonly height: number;
  /** Visible rows inside the enum values scroll container. */
  readonly enumRows: number;
}

/** The panel adds 25px of margins, borders and padding around its heading and rows.
 * The enum well adds another 22px around its values and action row. */
export function panelMetrics(
  frame: Frame,
  spec: PanelSpec | undefined,
  declaration = false,
): PanelMetrics {
  if (!spec) return { columns: false, height: 0, enumRows: 0 };
  const chrome = 25 + (frame.phone ? 40 : 32);
  const columns = frame.widePanel && !declaration;
  const identityRows = 3;
  if (spec.kind === "register") {
    const rows = identityRows + (columns ? 0 : 1);
    return { columns, height: chrome + rows * frame.fieldRow, enumRows: 0 };
  }
  const behaviorRows = 3 + Number(!columns) + Number(frame.phone);
  const baseRows = (columns ? 0 : identityRows) + behaviorRows + Number(spec.hasMoves);
  if (spec.kind === "field") {
    return { columns, height: chrome + baseRows * frame.fieldRow, enumRows: 0 };
  }
  const enumRows = Math.min(MOST_ROWS, spec.values);
  const enumWellChrome = 22 + (frame.phone ? 37 : 29);
  const enumRowHeight = frame.phone ? frame.fieldRow : 30;
  return {
    columns,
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
  return lines === 0 ? 0 : lines * 20 + 20;
}

/** Top padding (7) + bottom padding (8) + bottom border (1) of `.form`. */
const FORM_CHROME = 16;
const ACTIONS = 38;
/** Gap between table column and stacked declaration on `720px <= width < 960px`. */
const STACKED_GAP = 8;

/** The height of the open register below its bar. */
export function formHeight(frame: Frame, { fields, words, lines, panel }: Form) {
  const { height: panelHeight } = panelMetrics(frame, panel, lines > 0);
  if (frame.phone) {
    return FORM_CHROME + 30 + frame.fieldRow * fields + panelHeight + 44 + phoneDeclaration(lines);
  }
  const shown = shownFields(fields, lines > 0 && !frame.stacked && !panel);
  const tableHeight = (shown + words) * frame.fieldRow + ACTIONS + panelHeight;
  if (!frame.stacked || !lines) return FORM_CHROME + tableHeight;
  const declHeight = (shownFields(fields, true) + words + 1) * frame.fieldRow;
  return FORM_CHROME + tableHeight + STACKED_GAP + declHeight;
}
