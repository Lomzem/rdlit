import type { Diagnostic } from "@lomzem/rdl";
import type { Span } from "./sheet.ts";

/** Something unusual about a field that is no error. */
export interface Hint extends Span {
  readonly fact: string;
}

const FACTS: Readonly<Record<string, string>> = {
  "field.accesswidth": "crosses accesswidth",
  "field.access": "hw = w without we",
  "memory.access": "sw differs from mem",
};

/** In the order of the text. Two uses of a type give the same place, which counts once. */
export function hintsOf(diagnostics: readonly Diagnostic[]): readonly Hint[] {
  const hints = new Map<string, Hint>();
  for (const { code, range } of diagnostics) {
    const fact = FACTS[code];
    if (fact === undefined || !range) continue;
    hints.set(`${range.start} ${code}`, { from: range.start, to: range.end, fact });
  }
  return [...hints.values()].toSorted((one, other) => one.from - other.from);
}
