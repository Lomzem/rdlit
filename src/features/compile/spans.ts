import type { Change } from "#features/document";
import type { Span } from "./sheet.ts";

/**
 * Where a declaration is after some edits. Text that takes the place of the start keeps the declaration, unless nothing of it is
 * left.
 */
export function moveSpan({ from, to }: Span, changes: readonly Change[]): Span | undefined {
  let place = { from, to };
  for (const change of changes) {
    const { from: start, to: end, insert } = change;
    const isCut = start < place.from && place.from < end;
    if (isCut || (start === place.from && place.to <= end && start < end)) return undefined;
    const shift = insert.length - (end - start);
    const isBefore = start < place.from || (start === place.from && start === end);
    place = {
      from: isBefore ? place.from + shift : place.from,
      to: start < place.to ? Math.max(place.to, end) + shift : place.to,
    };
  }
  return place;
}
