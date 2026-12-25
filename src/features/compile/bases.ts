import { Comparison } from "./comparison.ts";
import type { Issue } from "./issues.ts";
import type { BaseReading } from "./reader.ts";
import { Sheet } from "./sheet.ts";
import type { Compared, Shown } from "./versions.ts";

/** An older text of the document. Each object is a text of its own, also with equal content. */
export interface Base {
  readonly name: string;
  readonly text: string;
}

/** What the page knows about a base, once the compiler read it. */
export interface Reviewed {
  /** The errors of the older text. With one, nothing compares it. */
  readonly issues: readonly Issue[];
  /** Belongs to the shown map. Until there is one, the base is still in work. */
  readonly comparison: Comparison | undefined;
}

interface Entry {
  readonly id: number;
  readonly base: Base;
  /** Whether the Worker in use has it. */
  isSent: boolean;
  failures: number;
  sheet: Sheet | undefined;
  reviewed: Reviewed | undefined;
}

/** The map that the page shows, and its number in the Worker. */
interface Current {
  readonly map: number;
  readonly sheet: Sheet;
}

function comparisonOf({ id, sheet }: Entry, compared: readonly Compared[], shown?: Current) {
  const found = compared.find(({ base }) => base === id);
  if (!found || !sheet || !shown) return undefined;
  return new Comparison(sheet, shown.sheet, found.comparison, { map: shown.map, base: id });
}

const MOST_FAILURES = 2;
const STOPPED: Issue = { from: 0, to: 0, message: "Compiler stopped", repair: undefined };

/** The older texts that the user compares with. An answer belongs to its base, and to no other. */
export class Bases {
  #entries: readonly Entry[] = [];
  #last = 0;
  /** The one that the Worker reads now. */
  #asked: number | undefined;

  /** Drops the bases that are not in the list. */
  set(bases: readonly Base[]) {
    this.#entries = [...new Set(bases)].map((base) => {
      const known = this.#entries.find((entry) => entry.base === base);
      if (known) return known;
      this.#last += 1;
      return {
        id: this.#last,
        base,
        isSent: false,
        failures: 0,
        sheet: undefined,
        reviewed: undefined,
      };
    });
  }

  get ids(): readonly number[] {
    return this.#entries.filter(({ isSent }) => isSent).map(({ id }) => id);
  }

  get #next() {
    return this.#entries.find(({ isSent, failures }) => !isSent && failures < MOST_FAILURES);
  }

  get isEmpty() {
    return this.#next === undefined;
  }

  /** The next one for the Worker. */
  ask() {
    const next = this.#next;
    if (!next) return undefined;
    next.isSent = true;
    this.#asked = next.id;
    return { base: next.id, text: next.base.text };
  }

  /** A new Worker has none of them. */
  restart() {
    for (const entry of this.#entries) entry.isSent = false;
  }

  /** Tells whether the Worker failed on a base, and not on the text. */
  fail() {
    const asked = this.#asked;
    this.#asked = undefined;
    const entry = this.#entries.find(({ id }) => id === asked);
    if (entry) {
      entry.failures += 1;
      if (entry.failures >= MOST_FAILURES) {
        entry.reviewed = { issues: [STOPPED], comparison: undefined };
      }
    }
    return asked !== undefined;
  }

  receive({ base, columns, issues, compared }: BaseReading, shown: Current | undefined) {
    this.#asked = undefined;
    const entry = this.#entries.find(({ id }) => id === base);
    if (!entry) return;
    entry.failures = 0;
    entry.sheet = columns && new Sheet(columns);
    entry.reviewed = { issues, comparison: comparisonOf(entry, compared, shown) };
  }

  /** The comparisons of a new map. Those of the map before it do not hold for it. */
  compare({ map, compared }: Pick<Shown, "map" | "compared">, sheet: Sheet) {
    for (const entry of this.#entries) {
      if (!entry.reviewed) continue;
      entry.reviewed = {
        ...entry.reviewed,
        comparison: comparisonOf(entry, compared, { map, sheet }),
      };
    }
  }

  get reviewed(): ReadonlyMap<Base, Reviewed> {
    return new Map(
      this.#entries.flatMap(({ base, reviewed }) => (reviewed ? [[base, reviewed]] : [])),
    );
  }
}
