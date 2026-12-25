import { compareMaps, type Instance } from "@lomzem/rdl";
import {
  isAddressable,
  LABELS,
  propertyIn,
  rowsOf,
  SEVERITIES,
  strictest,
  UNSET,
  type Draft,
  type Row,
  type Severity,
} from "./drafts.ts";
import type { Side } from "./side.ts";
import { Strings } from "./strings.ts";
import { undoAlone, undoOf } from "./undo.ts";

/**
 * What differs between two maps, in buffers like those of a map. A row is a register or a container
 * with the differences from `rowStart[n]` to `rowStart[n + 1]`. The rows with a breaking difference
 * come first, and then all others, each part in the order of the addresses.
 */
export interface ComparisonColumns {
  readonly strings: string;
  readonly stringEnds: Uint32Array;
  /** Whether both maps are complete. Else more can differ than the rows tell. */
  readonly isWhole: boolean;
  /** Places in the columns of the two maps, or -1. */
  readonly rowBefore: Int32Array;
  readonly rowAfter: Int32Array;
  /** The name, after the names of the containers around it that have a row in the map. */
  readonly rowTitleId: Uint32Array;
  readonly rowStart: Uint32Array;
  readonly labelId: Uint32Array;
  readonly severity: Uint8Array;
  readonly oldId: Uint32Array;
  readonly nowId: Uint32Array;
  /** The places of the field in the register of each map, or -1 for what belongs to no field. */
  readonly fieldBefore: Int32Array;
  readonly fieldAfter: Int32Array;
  /** What a change of the value changes, as `Sheet.sharedBy` names it. */
  readonly propertyId: Uint32Array;
  /** 1 if an edit takes the difference back where the text has the value. */
  readonly canRevert: Uint8Array;
  /** 1 if an edit takes it back for this instance alone, and not for others with the same type. */
  readonly canRevertAlone: Uint8Array;
}

/** A container that moved, came or went stands for all in it that did the same. */
class Containers {
  readonly #before: Side;
  readonly #after: Side;
  readonly #moved = new Map<Instance, bigint>();
  readonly #lone = new Set<Instance>();

  constructor(rows: readonly Row[], before: Side, after: Side) {
    this.#before = before;
    this.#after = after;
    for (const row of rows) this.#add(row);
  }

  #add({ before, after }: Row) {
    if (before && after) {
      if (!isAddressable(before) || !isAddressable(after)) return;
      if (before.address !== after.address) this.#moved.set(after, after.address - before.address);
      return;
    }
    const lone = before ?? after;
    if (lone) this.#lone.add(lone);
  }

  /** Without what the container of the row tells, or what the rows in this container tell. */
  told({ before, after, drafts }: Row): readonly Draft[] {
    if (before && after) {
      const [node, own] = [this.#after.node(after), this.#moved.get(after)];
      const around = this.#after.around(node);
      const isTold =
        around !== undefined &&
        !this.#after.isSplit(this.#after.node(around)) &&
        this.#moved.get(around) === own;
      const isFromElsewhere = drafts.some(({ label }) => label === LABELS.parent);
      return (isTold && !isFromElsewhere) || this.#after.isSplit(node)
        ? drafts.filter(({ label }) => label !== LABELS.address)
        : drafts;
    }
    const lone = before ?? after;
    if (!lone) return [];
    const side = before ? this.#before : this.#after;
    const node = side.node(lone);
    if (side.isSplit(node)) return [];
    const around = side.around(node);
    const isTold = around && this.#lone.has(around) && !side.isSplit(side.node(around));
    return isTold ? [] : drafts;
  }
}

/** What `systemrdl-compiler` makes of a node, if the library does not tell the same difference. */
function strangeDrafts(
  one: ReturnType<Side["facts"]>,
  other: ReturnType<Side["facts"]>,
): readonly Draft[] {
  const pairs = [
    ...(one.shift === other.shift ? [] : [[one.address, other.address] as const]),
    ...(one.strideShift === other.strideShift ? [] : [[one.stride, other.stride] as const]),
    ...(one.notes === other.notes ? [] : [[one.notes || UNSET, other.notes || UNSET] as const]),
  ];
  return pairs.map(([old, now]) => ({ label: "≠", severity: "unknown", old, now }));
}

/** Both compilers can agree on the new text and not on the old one, which is a difference too. */
function addStrange(rows: readonly Row[], before: Side, after: Side): readonly Row[] {
  if (!before.isStrange && !after.isStrange) return rows;
  const partners = new Map(rows.map((row) => [row.after, row.before]));
  const byPath = new Map(before.nodes.map((node) => [node.path, node]));
  const added = new Map<Instance, Row>();
  for (const [index, node] of after.nodes.entries()) {
    const partner = partners.has(node) ? partners.get(node) : byPath.get(node.path);
    const from = before.node(partner);
    if (!partner || from < 0 || after.isSplit(index)) continue;
    const drafts = strangeDrafts(before.facts(from), after.facts(index));
    if (drafts.length > 0) added.set(node, { before: partner, after: node, drafts });
  }
  const joined = rows.map((row) => {
    const more = row.after && added.get(row.after);
    if (!more || !row.after) return row;
    added.delete(row.after);
    return { ...row, drafts: [...row.drafts, ...more.drafts] };
  });
  return [...joined, ...added.values()];
}

function addressOf({ before, after }: Row) {
  const instance = after ?? before;
  return instance && isAddressable(instance) ? instance.address : -1n;
}

const RANK: Readonly<Record<Severity, number>> = { breaking: 0, unknown: 1, ordinary: 1 };

function byRank<T>(items: readonly T[], severityIn: (item: T) => Severity) {
  return items.toSorted((a, b) => RANK[severityIn(a)] - RANK[severityIn(b)]);
}

function rowSeverity({ drafts }: Row) {
  return strictest(drafts.map(({ severity }) => severity));
}

function sorted(rows: readonly Row[]) {
  const placed = rows
    .map((row) => ({ ...row, drafts: byRank(row.drafts, ({ severity }) => severity) }))
    .toSorted((a, b) => {
      const [one, other] = [addressOf(a), addressOf(b)];
      if (one === other) return 0;
      return one < other ? -1 : 1;
    });
  return byRank(placed, rowSeverity);
}

/** Two registers can have one title, and then each one has the names of all containers around it. */
function titlesOf(rows: readonly Row[], before: Side, after: Side): readonly string[] {
  const placed = rows.map((row) => {
    const [side, instance] = row.after ? [after, row.after] : [before, row.before];
    const node = side.node(instance);
    return { side, node, title: node < 0 ? (instance?.name ?? "") : side.title(node) };
  });
  const [once, twice] = [new Set<string>(), new Set<string>()];
  for (const { title } of placed) (once.has(title) ? twice : once).add(title);
  return placed.map(({ side, node, title }) =>
    node >= 0 && twice.has(title) ? side.fullTitle(node) : title,
  );
}

/** The differences behind the columns, in the same order. */
export interface Compared {
  readonly rows: readonly Row[];
  readonly columns: ComparisonColumns;
}

/** What the user sees as the difference between two maps. */
export function compare(before: Side, after: Side): Compared {
  const { changes, unlisted } = compareMaps(before.map, after.map);
  const all = changes.flatMap(rowsOf);
  const containers = new Containers(all, before, after);
  const told = all.map((row) => ({ ...row, drafts: containers.told(row) }));
  const rows = sorted(addStrange(told, before, after).filter(({ drafts }) => drafts.length > 0));
  const drafts = rows.flatMap((row) => {
    const [from, to] = [before.node(row.before), after.node(row.after)];
    return row.drafts.map((draft) => ({
      ...draft,
      from: before.field(draft.before, from),
      to: after.field(draft.after, to),
      property: propertyIn(draft),
      canRevert: undoOf(draft, row, before, after) !== undefined,
      canRevertAlone: undoAlone(draft, row) !== undefined,
    }));
  });
  const strings = new Strings();
  const place = (text: string) => strings.place(text);
  let end = 0;
  const columns = {
    isWhole: unlisted === "unchanged",
    rowBefore: Int32Array.from(rows, (row) => before.node(row.before)),
    rowAfter: Int32Array.from(rows, (row) => after.node(row.after)),
    rowTitleId: Uint32Array.from(titlesOf(rows, before, after), (title) => place(title)),
    rowStart: Uint32Array.from([0, ...rows.map((row) => (end += row.drafts.length))]),
    labelId: Uint32Array.from(drafts, ({ label }) => place(label)),
    severity: Uint8Array.from(drafts, ({ severity }) => SEVERITIES.indexOf(severity)),
    oldId: Uint32Array.from(drafts, ({ old }) => place(old)),
    nowId: Uint32Array.from(drafts, ({ now }) => place(now)),
    fieldBefore: Int32Array.from(drafts, ({ from }) => from),
    fieldAfter: Int32Array.from(drafts, ({ to }) => to),
    propertyId: Uint32Array.from(drafts, ({ property }) => place(property)),
    canRevert: Uint8Array.from(drafts, ({ canRevert }) => Number(canRevert)),
    canRevertAlone: Uint8Array.from(drafts, ({ canRevertAlone }) => Number(canRevertAlone)),
  };
  return { rows, columns: { ...columns, ...strings.finish() } };
}
