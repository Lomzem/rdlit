/** Replaces the text between two UTF-16 offsets. */
export interface Change {
  readonly from: number;
  readonly to: number;
  readonly insert: string;
}

const LAYOUT = /[ \t\r\n]*/y;
const ENDING = /\r\n?|\n/g;
const FIRST_ENDING = /\r\n?|\n/;
const BLANK_LINES = /^[ \t\r\n]*[\r\n]/;
const LINES = /^(?<end>[ \t]*)(?<ending>\r\n?|\n)(?<blank>[ \t\r\n]*[\r\n])?(?<indent>[ \t]*)$/;
/** The engine has no other indentation. */
export const ENGINE_INDENT = 4;
/** An unclosed comment, string or part in Perl takes the rest of the text. */
const TOKENS = {
  lineComment: /\/\/(?:[^\r\n]*[^ \t\r\n])?/,
  blockComment: /\/\*[\s\S]*?(?:\*\/|$)/,
  string: /"[^"\\]*(?:\\[\s\S][^"\\]*)*(?:"|\\?$)/,
  perl: /<%[\s\S]*?(?:%>|$)/,
  macroLine:
    /`(?:define|include|line|undef|if|ifdef|ifndef|elsif|else|endif)\b(?:(?:[^\r\n]*\\(?:\r\n?|\n))*[^\r\n]*[^ \t\r\n])?/,
  word: /[\\`]?\w+(?:'[bodhBODH]\w+)?/,
  operator: /<<|>>|[<>=!+%]=|&&|\|\||\*\*|~[&|^]|\^~|::|->|\*\/|%>|``/,
  other: /[\s\S]/,
};
const TOKEN = new RegExp(
  Object.values(TOKENS)
    .map(({ source }) => source)
    .join("|"),
  "y",
);

class Reader {
  readonly text: string;
  start = 0;
  end = 0;

  constructor(text: string) {
    this.text = text;
  }

  #read(pattern: RegExp) {
    this.start = this.end;
    pattern.lastIndex = this.start;
    if (pattern.test(this.text)) this.end = pattern.lastIndex;
    return this.text.slice(this.start, this.end);
  }

  layout() {
    return this.#read(LAYOUT);
  }

  token() {
    return this.#read(TOKEN);
  }

  get done() {
    return this.end === this.text.length;
  }
}

/** One spelling of each line ending. A lone CR is one too, as in an editor. */
export function normalizeEndings(text: string) {
  return text.includes("\r") ? text.replaceAll(ENDING, "\n") : text;
}

/** The engine drops any Unicode blanks at the end of a line comment or a macro line. */
function sameToken(token: string, formatted: string) {
  if (token === formatted) return true;
  const known = normalizeEndings(token);
  if (!/^(?:\/\/|`)/.test(token)) return known === formatted;
  return known.trimEnd() === formatted.trimEnd();
}

function replace(from: number, before: string, after: string): Change[] {
  if (before === after) return [];
  const shorter = Math.min(before.length, after.length);
  let head = 0;
  while (head < shorter && before[head] === after[head]) head += 1;
  let tail = 0;
  while (tail < shorter - head && before.at(-1 - tail) === after.at(-1 - tail)) tail += 1;
  const insert = after.slice(head, after.length - tail);
  return [{ from: from + head, to: from + before.length - tail, insert }];
}

/** Each change stays on its own line, unless the number of lines changes. */
function relayout(from: number, before: string, after: string): Change[] {
  const old = LINES.exec(before)?.groups;
  const wanted = LINES.exec(after)?.groups;
  if (from === 0 && !wanted) {
    const [blank = ""] = BLANK_LINES.exec(before) ?? [];
    return [...replace(0, blank, ""), ...replace(blank.length, before.slice(blank.length), after)];
  }
  if (!old || !wanted) return replace(from, before, after);
  const { end = "", ending = "", blank = "", indent = "" } = old;
  const below = from + end.length + ending.length;
  return [
    ...replace(from, end, wanted.end ?? ""),
    ...replace(below, blank, wanted.blank ?? ""),
    ...replace(below + blank.length, indent, wanted.indent ?? ""),
  ];
}

/** A layout with a line break ends with the indentation of the next line. */
function withIndent(layout: string, indent: number) {
  const start = layout.lastIndexOf("\n") + 1;
  if (start === 0 || indent === ENGINE_INDENT) return layout;
  return layout.slice(0, start) + " ".repeat(((layout.length - start) / ENGINE_INDENT) * indent);
}

/** The line breaks of `wanted` get the endings that the layout had. More of them repeat the last. */
function withEndings(wanted: string, layout: string, lastEnding: string) {
  if (!wanted.includes("\n")) return wanted;
  const endings = layout.match(ENDING) ?? [];
  let line = 0;
  return wanted.replaceAll("\n", () => endings[line++] ?? endings.at(-1) ?? lastEnding);
}

/**
 * The changes that give `text` the layout of `formatted`, in the order of the text. They replace
 * only spaces, tabs and line breaks, and keep the ending of each line and of the file. Undefined if
 * the two differ in a token.
 */
export function layoutChanges(
  text: string,
  formatted: string,
  indent = ENGINE_INDENT,
): Change[] | undefined {
  const changes: Change[] = [];
  const before = new Reader(text);
  const after = new Reader(formatted);
  const onlyLf = !text.includes("\r");
  let lastEnding = FIRST_ENDING.exec(text)?.[0] ?? "\n";

  for (;;) {
    const layout = before.layout();
    const { start } = before;
    const next = withIndent(after.layout(), indent);
    if (before.done || after.done) {
      const [ending = ""] = FIRST_ENDING.exec(layout) ?? [];
      if (layout !== ending) changes.push(...relayout(start, layout, ending));
      return before.done && after.done ? changes : undefined;
    }

    const wanted = onlyLf ? next : withEndings(next, layout, lastEnding);
    if (layout !== wanted) changes.push(...relayout(start, layout, wanted));
    if (!onlyLf) lastEnding = layout.match(ENDING)?.at(-1) ?? lastEnding;
    if (!sameToken(before.token(), after.token())) return undefined;
  }
}

export function apply(text: string, changes: readonly Change[]) {
  const kept = changes.map(
    ({ to, insert }, index) => insert + text.slice(to, changes[index + 1]?.from),
  );
  return text.slice(0, changes[0]?.from) + kept.join("");
}
