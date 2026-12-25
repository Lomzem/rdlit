import type { Span } from "./sheet.ts";

/** An enum of the text. The part of the text behind it that can name it ends at `scopeTo`. */
export interface DeclaredEnum extends Span {
  readonly name: string;
  readonly scopeTo: number;
}

interface Block {
  /** The enum with this body. */
  readonly of: Declaring | undefined;
  readonly declares: Declaring[];
}

type Declaring = { -readonly [Key in keyof DeclaredEnum]: DeclaredEnum[Key] };

const GAP = String.raw`(?:\s|/\*[^]*?\*/|//[^\n]*\n)+`;
const TOKENS = new RegExp(
  String.raw`/\*[^]*?\*/|//[^\n]*|"(?:[^"\\]|\\[^])*"|[{}]|\benum${GAP}\\?(?<name>\w+)`,
  "gu",
);

/**
 * All enums of a text, in its order. The nodes of the library tell them too, but it reads a body
 * only when something asks for it, and to read all of them for each letter takes too long.
 */
export function enumsIn(text: string): readonly DeclaredEnum[] {
  const found: Declaring[] = [];
  if (!/\benum\b/u.test(text)) return found;
  const blocks: Block[] = [];
  let next: Declaring | undefined;
  for (const { 0: token, index, groups } of text.matchAll(TOKENS)) {
    if (groups?.["name"] !== undefined) {
      next = { name: groups["name"], from: index, to: text.length, scopeTo: text.length };
      found.push(next);
    } else if (token === "{") {
      blocks.push({ of: next, declares: [] });
      next = undefined;
    } else if (token === "}") {
      const { of, declares } = blocks.pop() ?? { of: undefined, declares: [] };
      for (const one of declares) one.scopeTo = index;
      if (of) {
        of.to = index + 1;
        blocks.at(-1)?.declares.push(of);
      }
    }
  }
  return found;
}

function isVisible(one: DeclaredEnum, { from, to }: Span) {
  return (one.to <= from && from < one.scopeTo) || (from <= one.from && one.to <= to);
}

/** The enums that a place in the scope of this one can name with the same word. The last one wins. */
export function rivalsOf(enums: readonly DeclaredEnum[], one: DeclaredEnum) {
  const rivals = enums.filter(
    (other) => other.name === one.name && one.from <= other.from && other.from < one.scopeTo,
  );
  return (span: Span) => rivals.findLast((other) => isVisible(other, span));
}

/**
 * The enums that a part of the text can name: those before it in the scopes around it, and its own
 * ones. An inner one hides an outer one with the same name.
 */
export function visibleIn<Enum extends DeclaredEnum>(
  enums: readonly Enum[],
  span: Span,
): ReadonlyMap<string, Enum> {
  const seen = enums.filter((one) => isVisible(one, span));
  return new Map(seen.map((one) => [one.name, one]));
}
