export const CRLF = "\r\n";

/** What ends a new line in a text. A text with both kinds gets the one of its first line. */
export function lineBreakOf(text: string) {
  return /\r?\n/u.exec(text)?.[0] === CRLF ? CRLF : "\n";
}
