type Step =
  | { readonly kind: "one"; readonly from: ReadonlySet<string> }
  | { readonly kind: "many"; readonly slash: boolean }
  /** Goes on with the next step, or after this number of steps. */
  | { readonly kind: "optional"; readonly steps: number };

interface Bracket {
  readonly from: ReadonlySet<string>;
  readonly end: number;
}

const BYTES = Array.from({ length: 256 }, (_, byte) => String.fromCharCode(byte));
const WITHOUT_SLASH = BYTES.filter((byte) => byte !== "/");
const CLASSES = new Map([
  ["alnum", /[a-z\d]/iu],
  ["alpha", /[a-z]/iu],
  ["blank", /[ \t]/u],
  ["cntrl", /[\p{Cc}&&\p{ASCII}]/v],
  ["digit", /\d/u],
  ["graph", /[!-~]/u],
  ["lower", /[a-z]/u],
  ["print", /[ -~]/u],
  ["punct", /[!-/:-@[-`{-~]/u],
  ["space", /[\t-\r ]/u],
  ["upper", /[A-Z]/u],
  ["xdigit", /[\da-f]/iu],
]);
/** A class, or one byte that can begin a range. */
const MEMBER = /\[:([^\]]*):\]|(?:\\(.)|([^\\]))(?:-(?!\])(?:\\(.)|([^\\])))?/suy;

function bytesOf(member: RegExpExecArray, ignoreCase: boolean) {
  const [, name, ...ends] = member;
  const [first, last] = [ends[0] ?? ends[1] ?? "", ends[2] ?? ends[3]];
  if (name === undefined && last === undefined) return [first];
  const known = name === undefined ? undefined : CLASSES.get(name);
  if (name !== undefined && !known) return undefined;
  const has = (byte: string) =>
    known ? known.test(byte) : byte >= first && last !== undefined && byte <= last;
  return BYTES.filter(
    (byte) => has(byte) || (ignoreCase && /[a-z]/u.test(byte) && has(byte.toUpperCase())),
  );
}

/** The bytes of `[...]`, or undefined for one that git refuses. */
function bracketAt(glob: string, start: number, ignoreCase: boolean): Bracket | undefined {
  const negated = /[!^]/u.test(glob[start + 1] ?? "");
  const members = new Set<string>();
  MEMBER.lastIndex = start + (negated ? 2 : 1);
  do {
    const member = MEMBER.exec(glob);
    const bytes = member ? bytesOf(member, ignoreCase) : undefined;
    if (!bytes) return undefined;
    for (const byte of bytes) members.add(byte);
  } while (glob[MEMBER.lastIndex] !== "]");
  const from = new Set(WITHOUT_SLASH.filter((byte) => members.has(byte) !== negated));
  return { from, end: MEMBER.lastIndex + 1 };
}

function starsAt(glob: string, start: number): { readonly steps: readonly Step[]; end: number } {
  let end = start;
  while (glob[end] === "*") end += 1;
  const directories =
    end - start > 1 &&
    (start === 0 || glob[start - 1] === "/") &&
    (end === glob.length || glob[end] === "/" || glob.startsWith("\\/", end));
  if (!directories) return { steps: [{ kind: "many", slash: false }], end };
  const any: Step = { kind: "many", slash: true };
  if (glob[end] !== "/") return { steps: [any], end };
  const slash: Step = { kind: "one", from: new Set("/") };
  return { steps: [{ kind: "optional", steps: 2 }, any, slash], end: end + 1 };
}

/** Undefined for a pattern that matches nothing. */
function stepsOf(glob: string, ignoreCase: boolean) {
  const steps: Step[] = [];
  for (let at = 0; at < glob.length;) {
    const byte = glob.charAt(at);
    if (byte === "*") {
      const stars = starsAt(glob, at);
      steps.push(...stars.steps);
      at = stars.end;
      continue;
    }
    if (byte === "[") {
      const bracket = bracketAt(glob, at, ignoreCase);
      if (!bracket) return undefined;
      steps.push({ kind: "one", from: bracket.from });
      at = bracket.end;
      continue;
    }
    const escaped = byte === "\\" ? glob[at + 1] : undefined;
    if (byte === "\\" && escaped === undefined) return undefined;
    // Git does not fold the case of an escaped letter.
    const one = escaped ?? (ignoreCase ? foldCase(byte) : byte);
    steps.push({ kind: "one", from: new Set(byte === "?" ? WITHOUT_SLASH : one) });
    at += escaped === undefined ? 1 : 2;
  }
  return steps;
}

function reachable(steps: readonly Step[], from: Iterable<number>) {
  const states = new Set(from);
  // This also goes through the states that it adds.
  for (const state of states) {
    const step = steps[state];
    if (step?.kind === "many" || step?.kind === "optional") states.add(state + 1);
    if (step?.kind === "optional") states.add(state + 1 + step.steps);
  }
  return states;
}

function* statesAfter(steps: readonly Step[], states: Iterable<number>, byte: string) {
  for (const state of states) {
    const step = steps[state];
    if (step?.kind === "many" && (step.slash || byte !== "/")) yield state;
    if (step?.kind === "one" && step.from.has(byte)) yield state + 1;
  }
}

export function foldCase(text: string) {
  return text.replaceAll(/[A-Z]+/gu, (letters) => letters.toLowerCase());
}

/**
 * Matches as git does: https://git-scm.com/docs/gitignore#_pattern_format. Both texts have one
 * character for each byte, and `path` is in lower case for `ignoreCase`. It keeps all possible
 * states at once, so the time grows only with the two lengths.
 */
export function matchesGlob(glob: string, path: string, ignoreCase: boolean) {
  const steps = stepsOf(glob, ignoreCase);
  if (!steps) return false;
  let states = reachable(steps, [0]);
  for (const byte of path) {
    if (states.size === 0) return false;
    states = reachable(steps, statesAfter(steps, states, byte));
  }
  return states.has(steps.length);
}
