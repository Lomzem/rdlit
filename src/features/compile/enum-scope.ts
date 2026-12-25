import type { Span } from "./sheet.ts";

/** An enum of the text. The part of the text behind it that can name it ends at `scopeTo`. */
export interface DeclaredEnum extends Span {
  readonly name: string;
  readonly scopeTo: number;
}

/**
 * The enums that a part of the text can name: those before it in the scopes around it, and its own
 * ones. An inner one hides an outer one with the same name.
 */
export function visibleIn<Enum extends DeclaredEnum>(
  enums: readonly Enum[],
  { from, to }: Span,
): ReadonlyMap<string, Enum> {
  const seen = enums.filter(
    (one) => (one.to <= from && from < one.scopeTo) || (from <= one.from && one.to <= to),
  );
  return new Map(seen.map((one) => [one.name, one]));
}
