import type { Engine, Refusal } from "./engine.ts";
import { apply, layoutChanges, type Change } from "./layout.ts";
import { touchedChanges, type Range } from "./touched.ts";

export type Answer = readonly Change[] | Refusal;

function changesFor(engine: Engine, text: string, ranges: readonly Range[] | undefined): Answer {
  const whole = engine(text);
  if (typeof whole === "string") return whole;
  const all = layoutChanges(text, whole.formatted);
  if (all === undefined) return "unsafe";
  if (ranges === undefined) return all;

  const touched = touchedChanges(text, all, ranges);
  if (touched.length === 0 || touched.length === all.length) return touched;
  const partial = engine(apply(text, touched));
  if (typeof partial === "string") return partial;
  return partial.formatted === whole.formatted ? touched : "unsafe";
}

/** With `ranges`, only the lines that the user edited there get the new layout. */
export function format(engine: Engine, text: string, ranges?: readonly Range[]): Answer {
  const answer = changesFor(engine, text, ranges);
  return typeof answer === "string" ? answer : answer.toReversed();
}
