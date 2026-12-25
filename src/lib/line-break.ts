export const CRLF = "\r\n";

/**
 * What ends a new line at a place in a text: the same as the line around it, or else the line above.
 * The library writes its edits by this rule too, so a text with both kinds keeps each one near its
 * own.
 */
export function lineBreakAt(text: string, place: number) {
  const after = text.indexOf("\n", place);
  const end = after < 0 ? text.lastIndexOf("\n", place - 1) : after;
  return text[end - 1] === "\r" ? CRLF : "\n";
}
