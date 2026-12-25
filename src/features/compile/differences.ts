import type { Diagnostic } from "@lomzem/rdl";

/** Something that `systemrdl-compiler` does with a declaration, beside its address. */
export interface Note {
  /** Where the text says it. */
  readonly at: number;
  /** The instance, if the text sets a default for it. */
  readonly name: string;
  /** Whether it rejects the declaration because of the fact. */
  readonly rejects: boolean;
  readonly fact: string;
}

const DEFAULT =
  /^The nearest default of '(.*)' sets '.*', but systemrdl-compiler uses the default of '(.*)'\./u;
const REFUSED = /^systemrdl-compiler (?:rejects|refuses) (.*)\.$/su;
/** The words of a refusal that tell its reason. The rest is the same for each. */
const REASON =
  /'(?<name>[^']+)'|0x[\da-f]+|\bwithout\b(?: bits)?|\bhardware cannot write|\bsoftware cannot write|\bnot external/gu;
const SHORT: Readonly<Record<string, string>> = {
  "hardware cannot write": "without hw = w",
  "software cannot write": "without sw = w",
  "not external": "without external",
};

const CONFLICT = /at (0x[\da-f]+), because it ends '(.*)' at (0x[\da-f]+)/u;

/** `threshold without counter`, or `sticky, we` for two things that exclude each other. */
function reasonOf(sentence: string) {
  const [, own, other, end] = CONFLICT.exec(sentence) ?? [];
  if (own !== undefined) return `${own}, ${other} ends ${end}`;
  const words = [...sentence.matchAll(REASON)].map(
    ({ 0: word, groups }) => groups?.name ?? SHORT[word] ?? word,
  );
  return words
    .join(", ")
    .replaceAll(/,? (without[^,]*),? ?/gu, " $1 ")
    .trim();
}

function noteOf({ message, toolDifference, range }: Diagnostic): Note | undefined {
  const at = range?.start ?? 0;
  if (toolDifference?.what === "position") {
    const { msb, lsb } = toolDifference.other;
    return { at, name: "", rejects: false, fact: `[${msb}:${lsb}]` };
  }
  const [, name = "", setting] = DEFAULT.exec(message) ?? [];
  if (setting !== undefined) return { at, name, rejects: false, fact: setting };
  const [, refusal] = REFUSED.exec(message) ?? [];
  return refusal === undefined
    ? undefined
    : { at, name: "", rejects: true, fact: reasonOf(refusal) };
}

/**
 * The library tells the other places as data, but the rest only as sentences, so this file is the
 * only one that reads those.
 */
export function notesOf(diagnostics: readonly Diagnostic[]): readonly Note[] {
  return diagnostics
    .filter(({ code }) => code.endsWith(".tool-dependent"))
    .flatMap((diagnostic) => noteOf(diagnostic) ?? []);
}
