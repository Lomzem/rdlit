import type { Columns } from "./columns.ts";
import { compare, type Compared as Rows, type ComparisonColumns } from "./compare.ts";
import type { Row } from "./drafts.ts";
import type { MapEdit, Revert } from "./edits.ts";
import type { Packed } from "./pack.ts";
import { Side } from "./side.ts";
import { undoOf } from "./undo.ts";

/** What differs from the base with this number. */
export interface Compared {
  readonly base: number;
  readonly comparison: ComparisonColumns;
}

/** A map for the page. The page names it in each later request while it shows it. */
export interface Shown {
  readonly map: number;
  readonly columns: Columns;
  readonly compared: readonly Compared[];
}

interface Version {
  readonly side: Side;
  /** What differs from each base. */
  readonly rows: Map<number, readonly Row[]>;
}

/** The maps that the page can still ask about: the one that it shows, and those of the bases. */
export class Versions {
  readonly #maps = new Map<number, Version>();
  readonly #bases = new Map<number, Side>();

  /** Forgets what the page does not name. */
  keep(map: number | undefined, bases: readonly number[]) {
    for (const id of this.#maps.keys()) if (id !== map) this.#maps.delete(id);
    for (const id of this.#bases.keys()) if (!bases.includes(id)) this.#bases.delete(id);
  }

  #compare({ side, rows }: Version, base: number, before: Side): Compared {
    const compared: Rows = compare(before, side);
    rows.set(base, compared.rows);
    return { base, comparison: compared.columns };
  }

  /** Compares a new map, which gets this number, with each base. */
  show(map: number, packed: Packed): Shown {
    const version = { side: new Side(packed), rows: new Map() };
    this.#maps.set(map, version);
    const compared = Array.from(this.#bases, ([base, before]) =>
      this.#compare(version, base, before),
    );
    return { map, columns: packed.columns, compared };
  }

  /** Compares a new base with the map that the page shows, if this Worker made that map. */
  add(base: number, packed: Packed, map: number | undefined): readonly Compared[] {
    const [before, after] = [new Side(packed), this.#maps.get(map ?? -1)];
    this.#bases.set(base, before);
    return after ? [this.#compare(after, base, before)] : [];
  }

  /** The edit behind a revert, unless the page has another map now. */
  undo({ at, map, base, row, difference }: Revert): MapEdit | undefined {
    const [before, after] = [this.#bases.get(base), this.#maps.get(map)];
    const found = after?.rows.get(base)?.[row];
    const draft = found?.drafts[difference];
    const undo = before && after && draft && undoOf(draft, found, before, after.side);
    return undo && { ...undo, at };
  }

  /**
   * A revert takes its difference away and brings no other one. Else this tells what it did. A value
   * can have a second assignment, and other registers can have it from the same type.
   */
  refusalOf({ map, base, row, difference }: Revert, shown: Shown): string | undefined {
    const before = this.#bases.get(base);
    const [old, now] = [map, shown.map].map((id) =>
      this.#maps
        .get(id)
        ?.rows.get(base)
        ?.map((one) => (before ? toldBy(one, before) : [])),
    );
    const wanted = old?.[row]?.[difference];
    if (!old || !now || !wanted) return "Source changed";
    const known = new Set(
      old.flat().flatMap(({ thing, label, isLost }) => (isLost ? thing : thing + label)),
    );
    const isKnown = ({ thing, label }: Told) => known.has(thing) || known.has(thing + label);
    const other = now.flat().find((one) => !isKnown(one));
    if (other) return `Also changes ${other.name}`;
    const isThere = now
      .flat()
      .some((one) => one.thing === wanted.thing && one.label === wanted.label);
    return isThere ? "Set elsewhere" : undefined;
  }
}

interface Told {
  /** Names a register or a field in each comparison with the same base. */
  readonly thing: string;
  readonly label: string;
  /** Whether it is gone. If it comes back with another name, that is no new difference. */
  readonly isLost: boolean;
  readonly name: string | undefined;
}

function toldBy({ before, after, drafts }: Row, side: Side): readonly Told[] {
  const node = side.node(before);
  const { name } = after ?? before ?? {};
  return drafts.map(({ label, cause, ...draft }) => {
    const field = side.field(draft.before, node);
    const own = field < 0 ? (draft.after?.name ?? "") : field;
    const thing = `${node < 0 ? `+${name}` : node} ${own} `;
    return { thing, label, isLost: cause === "removed", name };
  });
}
