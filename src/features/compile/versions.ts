import type { Columns } from "./columns.ts";
import { compare, Side, type ComparisonColumns } from "./compare.ts";
import type { Packed } from "./pack.ts";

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

/** The maps that the page can still ask about: the one that it shows, and those of the bases. */
export class Versions {
  readonly #maps = new Map<number, Side>();
  readonly #bases = new Map<number, Side>();
  #last = 0;

  /** Forgets what the page does not name. */
  keep(map: number | undefined, bases: readonly number[]) {
    for (const id of this.#maps.keys()) if (id !== map) this.#maps.delete(id);
    for (const id of this.#bases.keys()) if (!bases.includes(id)) this.#bases.delete(id);
  }

  show(packed: Packed): Shown {
    const side = new Side(packed);
    this.#last += 1;
    this.#maps.set(this.#last, side);
    const compared = Array.from(this.#bases, ([base, before]) => ({
      base,
      comparison: compare(before, side),
    }));
    return { map: this.#last, columns: packed.columns, compared };
  }

  /** Compares a new base with the map that the page shows, if this Worker made that map. */
  add(base: number, packed: Packed, map: number | undefined): readonly Compared[] {
    const [before, after] = [new Side(packed), this.#maps.get(map ?? -1)];
    this.#bases.set(base, before);
    return after ? [{ base, comparison: compare(before, after) }] : [];
  }
}
