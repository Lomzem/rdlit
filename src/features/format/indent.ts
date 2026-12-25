export const INDENTS = [2, 4, 8] as const;
export type Indent = (typeof INDENTS)[number];

/** Code that stands at one of the indentations. A comment often has blanks of its own. */
const INDENTED = /^(?<blanks> {2}| {4}| {8})[\w\\]/mu;

/** The indentation of the first line that has one, because it is the one of the first level. */
export function indentOf(text: string): Indent {
  const width = INDENTED.exec(text)?.groups?.blanks?.length;
  return INDENTS.find((indent) => indent === width) ?? 4;
}
