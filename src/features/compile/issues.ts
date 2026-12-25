import { parseDocument, type Diagnostic, type SourceDocument } from "@lomzem/rdl";

export interface Repair {
  readonly at: number;
  readonly insert: string;
}

/** An error in the text. A repair is there only if the parser accepts the whole text with it. */
export interface Issue {
  readonly from: number;
  readonly to: number;
  readonly message: string;
  readonly repair: Repair | undefined;
}

type Source = Pick<SourceDocument, "id" | "text" | "comments">;

const MOST_ISSUES = 200;
const MISSING = /^Expecting token of type --> (\w+) <-- but found --> '(.*)' <--$/su;
const UNEXPECTED = /but found: '(.*)'$/su;
const SYMBOLS: Readonly<Record<string, string>> = {
  Semi: ";",
  Comma: ",",
  Colon: ":",
  Assign: "=",
  LBrace: "{",
  RBrace: "}",
  LParen: "(",
  RParen: ")",
  LBracket: "[",
  RBracket: "]",
};

/** The end of the last token before `position`, so that a missing symbol is where it belongs. */
function endOfTokenBefore({ text, comments }: Source, position: number) {
  let end = position;
  for (;;) {
    end = text.slice(0, end).trimEnd().length;
    const comment = comments.findLast(({ range }) => range.end <= position && range.end === end);
    if (!comment || comment.range.start >= end) return end;
    end = comment.range.start;
  }
}

function unexpected(found = "") {
  return found === "" ? "Incomplete" : `Unexpected ${found}`;
}

/** Some errors end with advice for a programmer, which nobody can follow here. */
function factOf(message: string) {
  return message.replace(/ Raise \w+ to allow more\.$/u, "").replace(/\.$/u, "");
}

/** The library did not read the text at all. */
export function refusalOf(message: string): Issue {
  return { from: 0, to: 0, message: factOf(message), repair: undefined };
}

function issueOf(source: Source, { message, range }: Diagnostic): Issue {
  const place = { from: range?.start ?? 0, to: range?.end ?? 0, repair: undefined };
  const [, token = "", found] = MISSING.exec(message) ?? [];
  const symbol = SYMBOLS[token];
  if (symbol !== undefined) {
    const at = endOfTokenBefore(source, place.from);
    return { from: at, to: at, message: `Missing ${symbol}`, repair: { at, insert: symbol } };
  }
  if (token !== "") return { ...place, message: unexpected(found) };
  const other = UNEXPECTED.exec(message);
  return { ...place, message: other ? unexpected(other[1]) : factOf(message) };
}

function accepts({ id, text }: Source, { at, insert }: Repair) {
  const repaired = parseDocument(text.slice(0, at) + insert + text.slice(at), id);
  return repaired.diagnostics.every(({ severity }) => severity !== "error");
}

/** Errors of the syntax cause errors of the meaning, so the second kind waits for the first. */
export function issuesOf(source: Source, diagnostics: readonly Diagnostic[]): readonly Issue[] {
  const errors = diagnostics.filter(({ severity }) => severity === "error");
  const syntax = errors.filter(({ code }) => code === "syntax.parse");
  const shown = (syntax.length > 0 ? syntax : errors).slice(0, MOST_ISSUES);
  const issues = shown.map((diagnostic) => issueOf(source, diagnostic));
  const [first] = issues;
  if (first?.repair && accepts(source, first.repair)) return [first];
  return issues.map((issue) => ({ ...issue, repair: undefined }));
}
