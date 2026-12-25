import type { Diagnostic, FieldInstance } from "@lomzem/rdl";
import { known, memberOf } from "./instances.ts";
import type { Span } from "./sheet.ts";

/** Something unusual about a field that is no error. */
export interface Hint extends Span {
  readonly fact: string;
  /** The places of the fields in the columns, if it is not true for each use of the type. */
  readonly fields?: readonly number[];
}

const FACTS: Readonly<Record<string, string>> = {
  "field.accesswidth": "crosses accesswidth",
  "memory.access": "sw differs from mem",
};

const READS = new Set(["r", "rw", "rw1"]);
/** They give the value of the field to the hardware in another way. */
const READERS = ["intr", "anded", "ored", "xored"];
const DRIVES_WRITES = ["intr", "counter", "sticky", "stickybit", "we", "wel"];

function isOn(field: FieldInstance, name: string) {
  const value = known(field, name);
  return value !== undefined && !(value.kind === "boolean" && !value.value);
}

/** The library has one code for two facts about the access of a field, `field.access`. */
function accessFact(field: FieldInstance) {
  const isSet = (name: string) => isOn(field, name);
  const [sw = "rw", hw = "rw"] = [memberOf(field, "sw"), memberOf(field, "hw")];
  if (!READS.has(sw) && !READS.has(hw)) return READERS.some(isSet) ? undefined : "never read";
  const isLost = hw === "w" && (sw === "rw" || sw === "rw1");
  return isLost && !DRIVES_WRITES.some(isSet) ? "hw = w without we" : undefined;
}

interface Placed {
  readonly fields: readonly FieldInstance[];
  /** Where the text has each of them. */
  readonly starts: ArrayLike<number>;
}

/** The uses of a type have one place in the text, and an assignment can give each its own fact. */
function accessHints(ranges: ReadonlyMap<number, Span>, { fields, starts }: Placed) {
  const hints = new Map<string, Hint & { readonly fields: number[] }>();
  if (ranges.size === 0) return [];
  for (const [index, field] of fields.entries()) {
    const range = ranges.get(starts[index] ?? -1);
    const fact = range && accessFact(field);
    if (!range || fact === undefined) continue;
    const key = `${range.from} ${fact}`;
    const hint = hints.get(key) ?? { ...range, fact, fields: [] };
    hint.fields.push(index);
    hints.set(key, hint);
  }
  return [...hints.values()];
}

/** In the order of the text. Two uses of a type give the same place, which counts once. */
export function hintsOf(diagnostics: readonly Diagnostic[], placed: Placed): readonly Hint[] {
  const hints = new Map<string, Hint>();
  const accesses = new Map<number, Span>();
  for (const { code, range } of diagnostics) {
    if (!range) continue;
    const place = { from: range.start, to: range.end };
    if (code === "field.access") accesses.set(range.start, place);
    const fact = FACTS[code];
    if (fact !== undefined) hints.set(`${range.start} ${code}`, { ...place, fact });
  }
  return [...hints.values(), ...accessHints(accesses, placed)].toSorted(
    (one, other) => one.from - other.from,
  );
}
