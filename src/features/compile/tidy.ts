import type { Change } from "#features/documents";
import { CRLF, lineBreakOf } from "#lib/line-break.ts";

const BLANKS = " \t";

function blanksBefore(text: string, place: number, limit: number) {
  let start = place;
  while (start > limit && BLANKS.includes(text[start - 1] ?? "\n")) start -= 1;
  return start;
}

function blanksAfter(text: string, place: number) {
  let end = place;
  while (end < text.length && BLANKS.includes(text[end] ?? "\n")) end += 1;
  return end;
}

/** The length of the line break at a place, or 0. */
function breakAt(text: string, place: number) {
  if (text.startsWith(CRLF, place)) return 2;
  return text[place] === "\n" ? 1 : 0;
}

/**
 * Takes the blanks out that the change would leave at the end of a line, and the line if nothing
 * else is on it. It moves no other text. `limit` is the end of the change before it.
 */
function tidy(text: string, { from, to, insert }: Change, limit: number): Change {
  const before = blanksBefore(text, from, limit);
  const after = blanksAfter(text, to);
  const isLineStart = before === 0 || text[before - 1] === "\n";
  const isLineEnd = after === text.length || breakAt(text, after) > 0;
  if (insert === "") {
    if (isLineStart && isLineEnd) return { from: before, to: after + breakAt(text, after), insert };
    // The end of a statement stands at its last word.
    const isEnd = isLineEnd || text[after] === ";";
    return { from: isEnd ? before : from, to: after, insert };
  }
  const first = breakAt(insert, 0);
  const start = first > 0 ? before : from;
  const isDoubled = first > 0 && isLineStart;
  const kept = isDoubled ? insert.slice(first) : insert;
  // A comment that stays brings its own line break.
  const isEnded = kept.endsWith("\n") && isLineEnd;
  return { from: start, to: isEnded ? after + breakAt(text, after) : to, insert: kept };
}

/** Two commands for the end of one body leave a line with only blanks between them. */
const BLANK_LINE_OR_STRING = /"(?:\\.|[^"\\])*"|\n[ \t]+(?=\n)/gsu;

function withoutBlankLines(insert: string) {
  return insert.replaceAll(BLANK_LINE_OR_STRING, (found) => (found.startsWith("\n") ? "" : found));
}

/** The changes stand from the last one in the text to the first one, as the library gives them. */
export function tidied(text: string, changes: readonly Change[]): readonly Change[] {
  const lineBreak = lineBreakOf(text);
  let current = text;
  return changes.map((change, index) => {
    const lines = change.insert.replaceAll(CRLF, "\n");
    const insert = withoutBlankLines(lines).replaceAll("\n", lineBreak);
    const limit = changes[index + 1]?.to ?? 0;
    const clean = tidy(current, { ...change, insert }, limit);
    current = current.slice(0, clean.from) + clean.insert + current.slice(clean.to);
    return clean;
  });
}
