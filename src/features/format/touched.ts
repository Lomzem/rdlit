import type { Change } from "./layout.ts";

/**
 * A part of the text, between two UTF-16 offsets. An empty one stands for a deletion. At the start
 * of a line it touches no line, because the deletion took whole lines. A range
 * completely outside the text touches no line either.
 */
export interface Range {
  readonly from: number;
  readonly to: number;
}

function isBreak(text: string, at: number) {
  return text[at] === "\n" || text[at] === "\r";
}

function lineStart(text: string, at: number) {
  let start = text[at - 1] === "\r" && text[at] === "\n" ? at - 1 : at;
  while (start > 0 && !isBreak(text, start - 1)) start -= 1;
  return start;
}

function nextLine(text: string, at: number) {
  let end = at;
  while (end < text.length && !isBreak(text, end)) end += 1;
  return end + (text.startsWith("\r\n", end) ? 2 : 1);
}

/** Each line goes by the offset of its start. */
function linesOf(text: string, { from, to }: Range) {
  const lines = [lineStart(text, from)];
  const last = lineStart(text, to);
  for (let line = lines[0] ?? last; line < last; lines.push(line)) line = nextLine(text, line);
  return lines;
}

function linesOfEdit(text: string, range: Range) {
  if (Math.min(range.from, range.to) > text.length) return [];
  const offsetIn = (offset: number) => Math.min(Math.max(offset, 0), text.length);
  const from = offsetIn(Math.min(range.from, range.to));
  const to = offsetIn(Math.max(range.from, range.to));
  if (from === to) return lineStart(text, from) === from ? [] : linesOf(text, { from, to });
  return linesOf(text, { from, to: to - 1 });
}

function linesOfChange(text: string, change: Change) {
  const lines = linesOf(text, change);
  const removesWholeLines =
    lines.length > 1 &&
    lines[0] === change.from &&
    lines.at(-1) === change.to &&
    change.insert === "";
  return removesWholeLines ? lines.slice(0, -1) : lines;
}

/** Only moves the columns of a line, as a longer name on the next line does. */
function movesColumns(text: string, { from, to, insert }: Change) {
  return (
    text[from - 1] === " " &&
    /^ +$/.test(text.slice(from, to) + insert) &&
    text.slice(lineStart(text, from), from).trim() !== ""
  );
}

/**
 * The changes on the edited lines. Lines next to them follow while only their columns move, so that
 * an aligned block stays aligned.
 */
export function touchedChanges(text: string, changes: readonly Change[], ranges: readonly Range[]) {
  const lines = changes.map((change) => linesOfChange(text, change));
  const moved = new Map<number, boolean>();
  for (const [index, change] of changes.entries()) {
    const moves = movesColumns(text, change);
    for (const line of lines[index] ?? []) moved.set(line, moves && moved.get(line) !== false);
  }

  const edited = ranges.flatMap((range) => linesOfEdit(text, range));
  const touched = new Set(edited);
  for (const start of edited) {
    for (let line = nextLine(text, start); moved.get(line); line = nextLine(text, line)) {
      if (touched.has(line)) break;
      touched.add(line);
    }
    for (let line = start; line > 0;) {
      line = lineStart(text, line - 1);
      if (touched.has(line) || !moved.get(line)) break;
      touched.add(line);
    }
  }
  return changes.filter((_, index) => lines[index]?.some((line) => touched.has(line)));
}
