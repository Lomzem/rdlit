const PAGE = 65_536;

export interface Page {
  readonly text: string;
}

/** Edits share the pages they do not touch, so storage writes only the new ones. */
export interface Text {
  readonly pages: readonly Page[];
  readonly length: number;
}

/**
 * Offsets count UTF-16 units of the exact text, so a CRLF line break is two units. A list of
 * changes applies in order, each change to the result of the one before.
 */
export interface Change {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

const contents = new WeakMap<Text, string>();

/** A slice can keep all of `whole` in memory. JSON makes a real copy of any string. */
function detach(slice: string, whole: string): string {
  return slice.length < whole.length / 2 ? String(JSON.parse(JSON.stringify(slice))) : slice;
}

function split(content: string): Page[] {
  if (content.length <= 2 * PAGE) return [{ text: content }];
  return Array.from({ length: Math.ceil(content.length / PAGE) }, (_, index) => ({
    text: content.slice(index * PAGE, (index + 1) * PAGE),
  }));
}

export function textOf(content: string): Text {
  return { pages: split(content), length: content.length };
}

export function textFrom(pages: readonly Page[]): Text {
  return { pages, length: pages.reduce((sum, { text }) => sum + text.length, 0) };
}

export function contentOf(text: Text): string {
  const known = contents.get(text);
  if (known !== undefined) return known;
  const content = text.pages.map((page) => page.text).join("");
  contents.set(text, content);
  return content;
}

export function fits({ from, to }: Change, { length }: Text) {
  return Number.isInteger(from) && Number.isInteger(to) && 0 <= from && from <= to && to <= length;
}

function lengthAt(pages: readonly Page[], index: number) {
  return pages[index]?.text.length ?? 0;
}

export function replace(text: Text, { from, to, insert }: Change): { text: Text; removed: string } {
  const { pages } = text;
  let first = 0;
  let start = 0;
  while (first < pages.length - 1 && start + lengthAt(pages, first) <= from) {
    start += lengthAt(pages, first);
    first += 1;
  }
  let end = first;
  let covered = start;
  while (end < pages.length && (end === first || covered < to)) {
    covered += lengthAt(pages, end);
    end += 1;
  }
  // Join a neighbour to a page that shrinks, or many small deletions leave many small pages.
  if (covered - start - (to - from) + insert.length < PAGE / 4 && end < pages.length) end += 1;

  const touched = pages
    .slice(first, end)
    .map((page) => page.text)
    .join("");
  const removed = detach(touched.slice(from - start, to - start), touched);
  const next = split(touched.slice(0, from - start) + insert + touched.slice(to - start));
  return {
    text: {
      pages: [...pages.slice(0, first), ...next, ...pages.slice(end)],
      length: text.length - removed.length + insert.length,
    },
    removed,
  };
}

/** One change that turns `before` into `after`. */
export function difference(before: string, after: string): Change[] {
  if (before === after) return [];
  const shorter = Math.min(before.length, after.length);
  let from = 0;
  while (from < shorter && before[from] === after[from]) from += 1;
  let tail = 0;
  while (tail < shorter - from && before.at(-1 - tail) === after.at(-1 - tail)) tail += 1;
  const insert = detach(after.slice(from, after.length - tail), after);
  return [{ from, to: before.length - tail, insert }];
}
