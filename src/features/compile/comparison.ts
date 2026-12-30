import type { ComparisonColumns } from "./compare.ts";
import { SEVERITIES, type Severity } from "./drafts.ts";
import { Reverts, type Compared, type Reverting } from "./reverts.ts";
import type { Bits, Field, Sheet } from "./sheet.ts";
import { textAt } from "./strings.ts";

/** One value that differs, for example the reset of a field. The first one of a row leads it. */
export interface Difference {
  readonly label: string;
  readonly isRename: boolean;
  readonly severity: Severity;
  readonly old: string;
  readonly now: string;
  /** The field in the older register and in the current one, or -1. */
  readonly before: number;
  readonly after: number;
}

/** Bits that differ. `isGone` marks those that no longer belong to the field. */
export interface Region extends Bits {
  readonly isGone: boolean;
}

/** A register or a container that differs. */
export interface ChangedRow {
  /** The nodes in the older map and in the current one, or -1. */
  readonly before: number;
  readonly after: number;
  readonly name: string;
  /** The larger one of both. */
  readonly width: number;
  readonly differences: readonly Difference[];
}

/** What differs between an older map and the current one. */
export class Comparison {
  readonly before: Sheet;
  readonly after: Sheet;
  readonly #columns: ComparisonColumns;
  readonly #reverts: Reverts;
  readonly #rows: ReadonlyMap<number, number>;
  readonly size: number;
  /** The rows with a breaking difference. They come before all others. */
  readonly breaking: number;

  constructor(before: Sheet, after: Sheet, columns: ComparisonColumns, compared: Compared) {
    this.before = before;
    this.after = after;
    this.#columns = columns;
    this.size = columns.rowAfter.length;
    this.#rows = new Map(Array.from(columns.rowAfter, (node, row) => [node, row]));
    this.#reverts = new Reverts({ before, after }, columns, this.#rows, compared);
    const other = columns.rowAfter.findIndex((_, row) => this.severity(row) !== "breaking");
    this.breaking = other < 0 ? this.size : other;
  }

  /** Whether more can differ than the rows tell, because a part of a map is missing. */
  get isPartial() {
    return !this.#columns.isWhole;
  }

  /** The node of a row in the current map, or -1. */
  node(row: number) {
    return this.#columns.rowAfter[row] ?? -1;
  }

  /** The row of a node of the current map, or -1. */
  rowOf(node: number) {
    return node < 0 ? -1 : (this.#rows.get(node) ?? -1);
  }

  /** Names a row in this comparison and in later ones. A removed register can have a new namesake. */
  key(row: number) {
    const { rowBefore, rowAfter, rowTitleId } = this.#columns;
    const [before, after] = [rowBefore[row] ?? -1, rowAfter[row] ?? -1];
    if (after >= 0) return `+${this.after.path(after)}`;
    return `-${before < 0 ? textAt(this.#columns, rowTitleId[row]) : this.before.path(before)}`;
  }

  /** The row with this key, or -1. */
  find(key: string) {
    return this.#columns.rowTitleId.findIndex((_, row) => this.key(row) === key);
  }

  /** The one of the difference that leads the row. */
  severity(row: number) {
    return this.#severityAt(this.#columns.rowStart[row] ?? 0);
  }

  #severityAt(at: number): Severity {
    return SEVERITIES[this.#columns.severity[at] ?? 0] ?? "ordinary";
  }

  row(row: number): ChangedRow {
    const { rowBefore, rowAfter, rowTitleId, rowStart } = this.#columns;
    const [before, after] = [rowBefore[row] ?? -1, rowAfter[row] ?? -1];
    const [start, end] = [rowStart[row] ?? 0, rowStart[row + 1] ?? 0];
    // The bits that a narrower register lost have a column too.
    const width = Math.max(
      before < 0 ? 0 : this.before.width(before),
      after < 0 ? 0 : this.after.width(after),
    );
    return {
      before,
      after,
      name: textAt(this.#columns, rowTitleId[row]),
      width: width || 32,
      differences: Array.from({ length: end - start }, (_, index) =>
        this.#difference(start + index),
      ),
    };
  }

  /** The field that a difference belongs to, unless it is one of the register. */
  fieldOf(changed: ChangedRow, { before, after }: Difference): Field | undefined {
    if (after >= 0) return this.after.field(changed.after, after);
    return before < 0 ? undefined : this.before.field(changed.before, before);
  }

  #difference(at: number): Difference {
    const { labelId, propertyId, oldId, nowId, fieldBefore, fieldAfter } = this.#columns;
    return {
      label: textAt(this.#columns, labelId[at]),
      isRename: textAt(this.#columns, propertyId[at]) === "name",
      severity: this.#severityAt(at),
      old: textAt(this.#columns, oldId[at]),
      now: textAt(this.#columns, nowId[at]),
      before: fieldBefore[at] ?? -1,
      after: fieldAfter[at] ?? -1,
    };
  }

  /** The way to take back a difference of a row, if there is one. */
  revertOf(row: number, difference: number): Reverting | undefined {
    return this.#reverts.of(row, difference);
  }

  /** The bits of the fields that differ, each field once, and the bits that it had and lost. */
  regions({ before, after, differences }: ChangedRow): readonly Region[] {
    const fields = new Map(
      differences
        .filter(({ before: from, after: to }) => from >= 0 || to >= 0)
        .map((difference) => [`${difference.before} ${difference.after}`, difference]),
    );
    return [...fields.values()].flatMap(({ before: from, after: to }) => {
      const old = from < 0 ? undefined : this.before.field(before, from);
      if (to < 0) return old ? [{ msb: old.msb, lsb: old.lsb, isGone: true }] : [];
      const { msb, lsb } = this.after.field(after, to);
      const above = { msb: old?.msb ?? -1, lsb: Math.max(msb + 1, old?.lsb ?? 0), isGone: true };
      const below = { msb: Math.min(lsb - 1, old?.msb ?? -1), lsb: old?.lsb ?? 0, isGone: true };
      const lost = [above, below].filter((region) => region.msb >= region.lsb);
      return [...lost, { msb, lsb, isGone: false }];
    });
  }
}
