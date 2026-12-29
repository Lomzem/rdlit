import type { Columns } from "./columns.ts";
import { assignmentsTo } from "./deletions.ts";
import { compare, type Compared as Rows, type ComparisonColumns } from "./compare.ts";
import type { Row } from "./drafts.ts";
import { EnumIndex } from "./enum-facts.ts";
import type { MapEdit, NamedField, Revert } from "./edits.ts";
import type { Packed } from "./pack.ts";
import type { Fact, Question } from "./reader.ts";
import { Side } from "./side.ts";
import { namesText } from "./strings.ts";
import { undoAlone, undoOf } from "./undo.ts";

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
  readonly packed: Packed;
  readonly enums: EnumIndex;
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
    const version = {
      packed,
      enums: new EnumIndex(packed),
      side: new Side(packed),
      rows: new Map(),
    };
    this.#maps.set(map, version);
    const compared = Array.from(this.#bases, ([base, before]) =>
      this.#compare(version, base, before),
    );
    return { map, columns: packed.columns, compared };
  }

  /** Nothing if this Worker did not make the map that the page shows. */
  factFor(map: number | undefined, { about, places }: Question): Fact | undefined {
    const version = this.#maps.get(map ?? -1);
    if (!version) return undefined;
    if (about === "assignments") return { assignments: assignmentsTo(version.packed, places) };
    const enums = version.enums.factsOf(places[0] ?? -1, about === "enums");
    return enums && { enums };
  }

  /** Compares a new base with the map that the page shows, if this Worker made that map. */
  add(base: number, packed: Packed, map: number | undefined): readonly Compared[] {
    const [before, after] = [new Side(packed), this.#maps.get(map ?? -1)];
    this.#bases.set(base, before);
    return after ? [this.#compare(after, base, before)] : [];
  }

  /**
   * The edits behind a revert, unless the page has another map now. If the first one is not
   * possible, the next one tells why.
   */
  undos({ at, map, base, row, difference, isAlone }: Revert): readonly MapEdit[] {
    const [before, after] = [this.#bases.get(base), this.#maps.get(map)];
    const found = after?.rows.get(base)?.[row];
    const draft = found?.drafts[difference];
    if (!before || !after || !draft) return [];
    const alone = isAlone ? undoAlone(draft, found) : undefined;
    const undos = [alone, undoOf(draft, found, before, after.side)];
    return undos.flatMap((undo) => (undo ? [{ ...undo, at }] : []));
  }

  /**
   * A revert takes its difference away, brings no other one, and changes only the registers and the
   * fields that the page named. Else this tells what it did. A value can have a second assignment,
   * and other registers can have it from the same type.
   */
  refusalOf(
    { map, base, row, difference, nodes, fields }: Revert,
    shown: Shown,
  ): string | undefined {
    const before = this.#bases.get(base);
    const [old, now] = [this.#maps.get(map), this.#maps.get(shown.map)];
    const [was, is] = [old, now].map((version) =>
      version?.rows.get(base)?.map((one) => (before ? toldBy(one, before) : [])),
    );
    const wanted = was?.[row]?.[difference];
    if (!old || !now || !was || !is || !wanted) return "Source changed";
    const known = new Set(was.flat().map(({ thing, values }) => thing + values));
    const left = is.flat();
    const others = [
      ...left.filter(({ thing, values }) => thing !== wanted.thing && !known.has(thing + values)),
      ...othersIn(old.side, now.side, {
        nodes: new Set(nodes),
        fields: new Set(fields.map(keyOf)),
      }),
    ].map(({ name }) => name);
    if (others.length > 0) return `Also changes ${namesText([...new Set(others)])}`;
    return left.some(({ thing }) => thing === wanted.thing) ? "Set elsewhere" : undefined;
  }
}

interface Told {
  /** Names a value of a register or a field in each comparison with the same base. */
  readonly thing: string;
  readonly values: string;
  readonly name: string;
}

function toldBy({ before, after, drafts }: Row, side: Side): readonly Told[] {
  const node = side.node(before);
  const { name = "" } = after ?? before ?? {};
  const row = node < 0 ? `+${(after ?? before)?.path}` : node;
  return drafts.map(({ label, old, now, ...draft }) => {
    const field = side.field(draft.before, node);
    const own = field < 0 ? (draft.after?.name ?? "") : field;
    return { thing: `${row} ${own} ${label}`, values: ` ${old} → ${now}`, name };
  });
}

interface Meant {
  readonly nodes: ReadonlySet<number>;
  /** The keys of the fields. Two uses of one type can have two names. */
  readonly fields: ReadonlySet<string>;
}

function keyOf({ node, name }: NamedField) {
  return `${node} ${name}`;
}

/**
 * What an edit changed in the map beside these nodes, and in them beside these fields. Something new
 * belongs to what is around it.
 */
function othersIn(old: Side, now: Side, { nodes, fields }: Meant) {
  const around = new Set([...nodes].map((node) => old.node(old.around(node))));
  return compare(old, now).rows.flatMap(({ before, after, drafts }) => {
    const isMeant = before
      ? nodes.has(old.node(before))
      : around.has(old.node(old.at(now.around(now.node(after))?.path)));
    if (!isMeant) return [{ name: (before ?? after)?.name ?? "" }];
    if (!before || !after) return [];
    return drafts.flatMap((draft) => {
      const field = draft.before ?? draft.after;
      const isNamed = !field || fields.has(keyOf({ node: old.node(before), name: field.name }));
      return isNamed ? [] : [{ name: field.name }];
    });
  });
}
