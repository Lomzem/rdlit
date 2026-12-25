import type { Diagnostic } from "@lomzem/rdl";

/** `systemrdl-compiler` puts this declaration elsewhere, and so many of its next siblings too. */
export interface Shift {
  readonly distance: bigint;
  readonly later: number;
}

/** Something else that `systemrdl-compiler` does with a field. */
export interface Note {
  /** Where the text says it. */
  readonly at: number;
  /** The instance, if the text sets a default for it. */
  readonly name: string;
  /** Whether it rejects the field because of the fact. */
  readonly rejects: boolean;
  readonly fact: string;
}

/** The library knows them only as sentences, so this file is the only one that reads those. */
export interface Differences {
  /** By `placeOf`. */
  readonly offsets: ReadonlyMap<string, Shift>;
  readonly strides: ReadonlyMap<string, bigint>;
  readonly notes: readonly Note[];
}

export const NO_DIFFERENCES: Differences = { offsets: new Map(), strides: new Map(), notes: [] };

const PLACE =
  /^The (offset|stride|position) of '(.*)' is (\S+), but systemrdl-compiler gives (\S+)\.(?: (\d+) later)?/u;
const DEFAULT =
  /^The nearest default of '(.*)' sets '.*', but systemrdl-compiler uses the default of '(.*)'\./u;
const REJECTED = /^systemrdl-compiler rejects a field with both '(.*)' and '(.*)'\.$/u;
const REJECTED_REFERENCE =
  /^systemrdl-compiler rejects a reference to '(.*)' of a field with '(.*)'\.$/u;

/** Names an instance by the place that makes it. One macro can make several at one place. */
export function placeOf(start: number, name: string) {
  return `${start} ${name}`;
}

function distanceOf(own: string, other: string) {
  const isKnown = [own, other].every((address) => /^0x[\da-f]+$/u.test(address));
  return isKnown ? BigInt(other) - BigInt(own) : undefined;
}

function noteOf(message: string): Omit<Note, "at"> | undefined {
  const [, name = "", setting] = DEFAULT.exec(message) ?? [];
  if (setting !== undefined) return { name, rejects: false, fact: setting };
  const [, one, two] = REJECTED.exec(message) ?? REJECTED_REFERENCE.exec(message) ?? [];
  return one === undefined ? undefined : { name: "", rejects: true, fact: `${one}, ${two}` };
}

export function differencesOf(diagnostics: readonly Diagnostic[]): Differences {
  const found = diagnostics.filter(({ code }) => code.endsWith(".tool-dependent"));
  if (found.length === 0) return NO_DIFFERENCES;
  const offsets = new Map<string, Shift>();
  const strides = new Map<string, bigint>();
  const notes: Note[] = [];
  for (const { message, range } of found) {
    const at = range?.start ?? 0;
    const [, what, name = "", own = "", other = "", later = "0"] = PLACE.exec(message) ?? [];
    const distance = distanceOf(own, other);
    const note = what === "position" ? { name: "", rejects: false, fact: other } : noteOf(message);
    if (note) notes.push({ at, ...note });
    if (distance === undefined) continue;
    if (what === "stride") strides.set(placeOf(at, name), distance);
    else offsets.set(placeOf(at, name), { distance, later: Number(later) });
  }
  return { offsets, strides, notes };
}
