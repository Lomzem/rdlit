import { presentableDiff } from "@codemirror/merge";
import type { Change } from "#features/documents";

/** Beyond these limits, larger parts of the texts count as one difference. */
const PRECISION = { scanLimit: 2_000, timeout: 200 };
const MOST_HUNKS = 100;

/** A place where the two texts differ. `changes` make mine equal to theirs there. */
export interface Hunk {
  readonly from: number;
  readonly mine: string;
  readonly theirs: string;
  /** What the text describes at this place, as far as the text before it tells. */
  readonly property: string | undefined;
  readonly changes: readonly Change[];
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

/** A part of mine that stands for a part of theirs. */
interface Pair {
  readonly fromA: number;
  readonly toA: number;
  readonly fromB: number;
  readonly toB: number;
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

export function hunksOf(mine: string, theirs: string): readonly Hunk[] {
  const pairs = joined(
    presentableDiff(mine, theirs, PRECISION).map((pair) => wholeWords(mine, theirs, pair)),
  );
  const all = pairs.map(({ fromA, toA, fromB, toB }): Hunk => {
    const insert = theirs.slice(fromB, toB);
    return {
      from: fromA,
      mine: mine.slice(fromA, toA),
      theirs: insert,
      property: propertyBefore(mine.slice(Math.max(0, fromA - 500), fromA)),
      changes: [{ from: fromA, to: toA, insert }],
    };
  });
  const [first, ...rest] = all.slice(MOST_HUNKS);
  if (!first) return all;
  const changes = [first, ...rest].flatMap((hunk) => hunk.changes);
  return [...all.slice(0, MOST_HUNKS), { ...first, property: undefined, changes }];
}

const LONGEST = 24;

/** One short line of a text, or a dash for nothing. */
export function shortened(text: string) {
  const line = text.replaceAll(/\s+/gu, " ").trim();
  if (line === "") return text === "" ? "—" : "␣";
  return line.length <= LONGEST ? line : `${line.slice(0, LONGEST - 1)}…`;
}
