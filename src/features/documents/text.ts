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

/** A slice can keep all of a longer string in memory. JSON makes a real copy of any string. */
function detach(slice: string, length: number): string {
  return slice.length < length / 2 ? String(JSON.parse(JSON.stringify(slice))) : slice;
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

function replace(text: Text, { from, to, insert }: Change): Text {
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
  const next = split(touched.slice(0, from - start) + insert + touched.slice(to - start));
  return {
    pages: [...pages.slice(0, first), ...next, ...pages.slice(end)],
    length: text.length - (to - from) + insert.length,
  };
}

/** Without the whole text, which a large file would have to join again for each key. */
function partOf({ pages }: Text, from: number, to: number) {
  let part = "";
  let start = 0;
  for (const page of pages) {
    if (start >= to) break;
    const end = start + page.text.length;
    if (end > from) part += page.text.slice(Math.max(0, from - start), to - start);
    start = end;
  }
  return part;
}

/** Joins changes with less than a page between them, because each one writes its pages again. */
function joined(text: Text, atOnce: readonly Change[]) {
  const all: { from: number; to: number; parts: string[] }[] = [];
  for (const { from, to, insert } of atOnce) {
    const last = all.at(-1);
    if (last && from - last.to < PAGE) {
      last.parts.push(partOf(text, last.to, from), insert);
      last.to = to;
    } else all.push({ from, to, parts: [insert] });
  }
  return all.map(({ from, to, parts }): Change => ({ from, to, insert: parts.join("") }));
}

/** Makes changes that have their places in this text and come in its order. */
export function replaceAll(text: Text, atOnce: readonly Change[]) {
  return {
    text: joined(text, atOnce).reduceRight(replace, text),
    removed: atOnce.map(({ from, to }) => detach(partOf(text, from, to), PAGE)),
  };
}

export function difference(before: string, after: string): Change[] {
  if (before === after) return [];
  const shorter = Math.min(before.length, after.length);
  let from = 0;
  while (from < shorter && before[from] === after[from]) from += 1;
  let tail = 0;
  while (tail < shorter - from && before.at(-1 - tail) === after.at(-1 - tail)) tail += 1;
  const insert = detach(after.slice(from, after.length - tail), after.length);
  return [{ from, to: before.length - tail, insert }];
}
