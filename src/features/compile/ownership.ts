import type { Drift } from "./drift.ts";
import type { Declaration, Sheet, Span } from "./sheet.ts";

type Holds = (span: Span, position: number) => boolean;

const touches: Holds = ({ from, to }, position) => from <= position && position <= to;
const holdsNext: Holds = ({ from, to }, position) => from <= position && position < to;
const holdsLast: Holds = ({ from, to }, position) => from < position && position <= to;

function sizeOf({ span: { from, to } }: { span: Span }) {
  return to - from;
}

/** The declarations of a map that `holds` accepts at a place in the current text. */
function declarationsAt(
  { sheet, drift }: { sheet: Sheet; drift: Drift },
  position: number,
  holds: Holds,
) {
  // Text that took the place of other text has a range in the compiled text and not one place.
  const before = [position - 1, position].map((place) => drift.toSheet(Math.max(0, place), -1));
  const after = [position, position + 1].map((place) => drift.toSheet(place));
  const ends = [...new Set([...before, ...after])];
  const near = ends.flatMap((end) => [
    ...sheet.declarationsAt(end, -1),
    ...sheet.declarationsAt(end, 1),
  ]);
  return near.flatMap((declaration) => {
    const current = drift.spanInText(declaration.span);
    return current && holds(current, position) ? [{ ...declaration, current }] : [];
  });
}

function smallest<Found extends { span: Span }>(found: readonly Found[]) {
  return found.toSorted((a, b) => sizeOf(a) - sizeOf(b))[0];
}

/**
 * The smallest declaration around a place, also at its two ends. Newer text belongs to none. Between
 * two of them without a space, the second one has the place.
 */
export function declarationAt(
  sheet: Sheet,
  drift: Drift,
  position: number,
): Declaration | undefined {
  const all = declarationsAt({ sheet, drift }, position, touches);
  const starting = all.filter(({ current }) => current.from === position);
  const found = smallest(starting.length > 0 ? starting : all);
  return found && { node: found.node, field: found.field };
}

/**
 * The registers that an error belongs to. It must lie in their text, or in a type that they use. An
 * error without a length stands behind its text.
 */
export function registersAt(sheet: Sheet, drift: Drift, { from, to }: Span): readonly number[] {
  const holds = from === to ? holdsLast : holdsNext;
  const found = smallest(declarationsAt({ sheet, drift }, from, holds));
  return found ? sheet.registersOf(found.span) : [];
}
