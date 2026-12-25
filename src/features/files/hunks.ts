import { pairsOf, type Pair } from "./pairs.ts";

/** A place where the two texts differ. */
export interface Hunk {
  readonly from: number;
  readonly to: number;
  readonly mine: string;
  readonly theirs: string;
  /** What the text describes at this place, as far as the text before it tells. */
  readonly property: string | undefined;
  /** Whether this is about the end of each line, and not about a place. */
  readonly isEndings?: boolean;
}

/** From the end of the statement before to this place. */
function propertyBefore(text: string) {
  const start = Math.max(text.lastIndexOf(";"), text.lastIndexOf("{"), text.lastIndexOf("}"));
  const statement = text.slice(start + 1);
  if (/\[[^\]]*$/u.test(statement)) return "Bits";
  if (/@[^=]*$/u.test(statement)) return "Address";
  const [, name] = /(\w+)[^=\n]*=[^=\n]*$/u.exec(statement) ?? [];
  // `} name[7:0] = 0x1` gives a reset, and `sw = rw` a property.
  return name !== undefined && text[start] === "}" ? "Reset" : name;
}

const isWord = (character = "") => /[\w']/u.test(character);

/** The whole numbers and names, because `0x1` and `0x3` differ and not `1` and `3`. */
function wholeWords(mine: string, theirs: string, { fromA, toA, fromB, toB }: Pair): Pair {
  let [before, after] = [0, 0];
  if (isWord(mine[fromA]) || isWord(theirs[fromB])) {
    while (isWord(mine[fromA - before - 1])) before += 1;
  }
  if (isWord(mine[toA - 1]) || isWord(theirs[toB - 1])) {
    while (isWord(mine[toA + after])) after += 1;
  }
  return { fromA: fromA - before, toA: toA + after, fromB: fromB - before, toB: toB + after };
}

/** Two changes in one word are one. */
function joined(pairs: readonly Pair[]) {
  const all: Pair[] = [];
  for (const pair of pairs) {
    const last = all.at(-1);
    if (!last || last.toA < pair.fromA || last.toB < pair.fromB) all.push(pair);
    else all.splice(-1, 1, { ...last, toA: pair.toA, toB: pair.toB });
  }
  return all;
}

type Ending = "LF" | "CRLF";

/** Nothing if the text has no line breaks, or both kinds. */
function endingOf(text: string): Ending | undefined {
  if (!text.includes("\n")) return undefined;
  if (!text.includes("\r\n")) return "LF";
  // A return before a CRLF would be a part of the line break after a change of the endings.
  return /(?<!\r)\n|\r\r\n/u.test(text) ? undefined : "CRLF";
}

/** `ending` is what a difference of the endings has as its text. */
export function withEnding(text: string, ending: string) {
  return text.replaceAll(/\r?\n/gu, ending === "LF" ? "\n" : "\r\n");
}

/** Another ending of all lines is one difference, and the others do not depend on it. */
export function hunksOf(mine: string, theirs: string): readonly Hunk[] {
  const [own, other] = [endingOf(mine), endingOf(theirs)];
  if (own === undefined || other === undefined || own === other) return placesOf(mine, theirs);
  const endings = {
    from: 0,
    to: 0,
    mine: own,
    theirs: other,
    property: "Line endings",
    isEndings: true,
  };
  return [endings, ...placesOf(mine, withEnding(theirs, own))];
}

function placesOf(mine: string, theirs: string) {
  const pairs = joined(pairsOf(mine, theirs).map((pair) => wholeWords(mine, theirs, pair)));
  return pairs.map(({ fromA, toA, fromB, toB }): Hunk => ({
    from: fromA,
    to: toA,
    mine: mine.slice(fromA, toA),
    theirs: theirs.slice(fromB, toB),
    property: propertyBefore(mine.slice(Math.max(0, fromA - 500), fromA)),
  }));
}

const LONGEST = 24;
const MOST_READ = 1000;

/** One short line of a text, the number of its lines, or a dash for nothing. */
export function shortened(text: string) {
  const line = text.slice(0, MOST_READ).replaceAll(/\s+/gu, " ").trim();
  if (line === "") return text === "" ? "—" : "␣";
  if (line.length <= LONGEST) return line;
  const lines = text.trim().split("\n").length;
  return lines > 1 ? `${lines} lines` : `${line.slice(0, LONGEST - 1)}…`;
}
