import {
  countUpTo,
  type Bits,
  type Comparison,
  type Declaration,
  type Difference,
  type Sheet,
} from "#features/compile";
import type { Rows } from "./rows.ts";

type Severity = Difference["severity"];

export const SIGNS: Readonly<Record<Severity, string>> = {
  breaking: "◆",
  unknown: "?",
  ordinary: "▲",
};

/** Another compiler has the register in another way. */
const DIFFERENT = "≠";
const RANK = [SIGNS.breaking, SIGNS.unknown, SIGNS.ordinary, DIFFERENT];

/** What changed in a register. */
export interface ChangeMark {
  readonly sign: string;
  readonly severity: Severity;
  /** The first change, for example `Reset 0x1 → 0x5`. */
  readonly text: string;
}

export interface Underline extends Bits {
  readonly severity: Severity;
}

/** A sign beside the overview, in pixels from its top. */
export interface OverviewMark {
  readonly node: number;
  readonly sign: string;
  readonly top: number;
}

function strictest(one: Severity, other: Severity): Severity {
  return RANK.indexOf(SIGNS[one]) <= RANK.indexOf(SIGNS[other]) ? one : other;
}

/** The changes since the older text, as the map shows them. */
export class ChangeMarks {
  readonly #comparison: Comparison | undefined;
  readonly #sheet: Sheet;
  /** The changed nodes in the order of the map. */
  readonly #nodes: Int32Array;

  /** A comparison of another map tells nothing about this one. */
  constructor(sheet: Sheet, comparison: Comparison | undefined) {
    this.#sheet = sheet;
    this.#comparison = comparison?.after === sheet ? comparison : undefined;
    const { size = 0 } = this.#comparison ?? {};
    const all = Int32Array.from({ length: size }, (_, row) => this.#comparison?.node(row) ?? -1);
    this.#nodes = all.filter((node) => node >= 0).toSorted();
  }

  #changed(node: number) {
    const row = this.#comparison?.rowOf(node) ?? -1;
    return row < 0 ? undefined : this.#comparison?.row(row);
  }

  #severityOf(node: number): Severity {
    const comparison = this.#comparison;
    return comparison?.severity(comparison.rowOf(node)) ?? "ordinary";
  }

  /** What changed in a register or a container. */
  of(node: number): ChangeMark | undefined {
    const lead = this.#changed(node)?.differences[0];
    if (!lead) return undefined;
    const { severity, label, old, now } = lead;
    return { sign: SIGNS[severity], severity, text: `${label} ${old} → ${now}` };
  }

  /** The strictest change inside a container whose registers have no row. */
  inside(node: number): Severity | undefined {
    const [from, to] = [node, this.#sheet.end(node) - 1].map((last) =>
      countUpTo(this.#nodes, last),
    );
    const nodes = [...this.#nodes.subarray(from, to)];
    return nodes
      .map((one) => this.#severityOf(one))
      .reduce<Severity | undefined>(
        (most, one) => (most === undefined ? one : strictest(most, one)),
        undefined,
      );
  }

  /** The next breaking change after a register, and after the last one the first. */
  breakAfter(node: number): Declaration | undefined {
    const nodes = [...this.#nodes].filter((one) => this.#severityOf(one) === "breaking");
    const next = nodes.find((one) => one > node) ?? nodes[0];
    if (next === undefined) return undefined;
    return { node: next, field: this.#changed(next)?.differences[0]?.after ?? -1 };
  }

  /** The bits that changed. A change of the register itself has all of them. */
  under(node: number): readonly Underline[] {
    const changed = this.#changed(node);
    if (!changed) return [];
    const { after: sheet, before: older } = this.#comparison ?? {};
    const last = this.#sheet.width(node) - 1;
    const found = changed.differences.map(({ before, after, severity }) => {
      const field = after >= 0 ? sheet?.field(node, after) : older?.field(changed.before, before);
      if (before < 0 && after < 0) return { msb: last, lsb: 0, severity };
      return { msb: Math.min(last, field?.msb ?? last), lsb: field?.lsb ?? 0, severity };
    });
    const byBits = new Map<string, Underline>();
    for (const one of found) {
      const key = `${one.msb}:${one.lsb}`;
      const known = byBits.get(key)?.severity ?? one.severity;
      byBits.set(key, { ...one, severity: strictest(known, one.severity) });
    }
    return [...byBits.values()];
  }

  /** The signs beside the overview. Where many are close, the first strict one stands for them. */
  overview(rows: Rows, height: number, distance: number, different: readonly number[]) {
    const found = new Map<number, { readonly node: number; readonly sign: string }>();
    const add = (node: number, sign: string) => {
      let at = node;
      while (at >= 0 && rows.of(at) < 0) at = this.#sheet.parent(at);
      const row = rows.of(at);
      if (row < 0 || rankOf(sign) >= rankOf(found.get(row)?.sign)) return;
      found.set(row, { node: at, sign });
    };
    for (const node of this.#nodes) add(node, SIGNS[this.#severityOf(node)]);
    for (const node of different) add(node, DIFFERENT);
    const all = [...found.entries()].toSorted(([one], [other]) => one - other);
    return spread(grouped(all, rows.length, height, distance), rows.length, height, distance);
  }
}

type Found = readonly [row: number, mark: { readonly node: number; readonly sign: string }];

function rankOf(sign: string | undefined) {
  return sign === undefined ? RANK.length : RANK.indexOf(sign);
}

function grouped(all: readonly Found[], rows: number, height: number, distance: number) {
  const slots = Math.max(1, Math.floor((height - 24) / distance));
  if (all.length <= slots) return all;
  const kept = new Map<number, Found>();
  for (const one of all) {
    const slot = Math.floor((one[0] * slots) / rows);
    if (rankOf(one[1].sign) < rankOf(kept.get(slot)?.[1].sign)) kept.set(slot, one);
  }
  return [...kept.values()];
}

/** Each sign is at its register, or as near as the ones around it allow. */
function spread(all: readonly Found[], rows: number, height: number, distance: number) {
  let used = -distance;
  return all.map(([row, { node, sign }], index): OverviewMark => {
    const own = ((row + 0.5) * height) / rows;
    const last = height - distance / 2 - (all.length - index - 1) * distance;
    used = Math.min(last, Math.max(distance / 2, own, used + distance));
    return { node, sign, top: Math.max(8, used) };
  });
}
