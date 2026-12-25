type Value = string | boolean | undefined;
type Setting = readonly [name: string, value: Value];

export interface AttributesFile {
  /** From the repository root to the file, for example `rtl/regs`. Empty for the root. */
  readonly directory: string;
  readonly text: string;
}

const MACRO = "[attr]";
const BUILT_IN_MACRO = `${MACRO}binary -diff -merge -text`;
const LINE = /^[ \t\r\n]*(?:"((?:[^"\\]|\\.)*)"|([^\s"]\S*))(.*)$/su;
const ESCAPES: Readonly<Record<string, string>> = {
  a: "\u0007",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
};
const CLASSES: Readonly<Record<string, string>> = {
  alnum: "a-zA-Z0-9",
  alpha: "a-zA-Z",
  blank: " \\t",
  cntrl: "\\x00-\\x1f\\x7f",
  digit: "0-9",
  graph: "\\x21-\\x7e",
  lower: "a-z",
  print: "\\x20-\\x7e",
  punct: "\\x21-\\x2f\\x3a-\\x40\\x5b-\\x60\\x7b-\\x7e",
  space: "\\s",
  upper: "A-Z",
  xdigit: "0-9a-fA-F",
};
const BRACKET = /\[([!^]?)(\]?(?:\[:\w+:\]|\\.|[^\]\\])*)\]/uy;
const GLOB = /\*+|\?|\\(.)|./gsu;

/** Git compares patterns byte by byte, so one letter can need several `?`. */
function bytesOf(text: string) {
  return Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join("");
}

function literal(character: string) {
  return `\\x${character.charCodeAt(0).toString(16).padStart(2, "0")}`;
}

function bracketAt(glob: string, index: number) {
  BRACKET.lastIndex = index;
  const [whole = "", negation = "", members = ""] = BRACKET.exec(glob) ?? [];
  const inside = members.replaceAll(
    /\[:(\w+):\]|\\(.)|(-)|./gsu,
    (member, name?: string, escaped?: string, range?: string) => {
      if (name !== undefined) return CLASSES[name] ?? "";
      return range ?? literal(escaped ?? member);
    },
  );
  return { length: whole.length, source: `(?!/)[${negation && "^"}${inside}]` };
}

function matcherOf(glob: string): (path: string) => boolean {
  let source = "";
  for (let index = 0; index < glob.length;) {
    if (glob[index] === "[") {
      const bracket = bracketAt(glob, index);
      if (bracket.length === 0) return () => false;
      source += bracket.source;
      index += bracket.length;
      continue;
    }
    GLOB.lastIndex = index;
    const [token = "", escaped] = GLOB.exec(glob) ?? [];
    const starts = index === 0 || glob[index - 1] === "/";
    index += token.length;
    const slashes = token.startsWith("**") && starts;
    if (slashes && glob[index] === "/") {
      source += "(?:.*/)?";
      index += 1;
    } else if (slashes && index === glob.length) source += ".*";
    else if (token.startsWith("*")) source += "[^/]*";
    else source += token === "?" ? "[^/]" : literal(escaped ?? token);
  }
  const pattern = new RegExp(`^${source}$`, "su");
  return (path) => pattern.test(path);
}

function settingOf(word: string): Setting {
  const [name = "", value] = word.split(/=(.*)/su);
  if (value !== undefined) return [name, value];
  if (word.startsWith("-")) return [word.slice(1), false];
  return word.startsWith("!") ? [word.slice(1), undefined] : [word, true];
}

function unquote(text: string) {
  return bytesOf(text).replaceAll(/\\([0-7]{3}|.)/gsu, (_, code: string) =>
    code.length === 3 ? String.fromCharCode(Number.parseInt(code, 8)) : (ESCAPES[code] ?? code),
  );
}

function matches(pattern: string, directory: string, path: string) {
  if (pattern.startsWith("!") || pattern.endsWith("/")) return false;
  if (!pattern.includes("/")) return matcherOf(pattern)(path.slice(path.lastIndexOf("/") + 1));
  const inside = directory === "" ? path : path.slice(directory.length + 1);
  return matcherOf(pattern.replace(/^\//u, ""))(inside);
}

interface Rule {
  readonly pattern: string;
  /** A macro gives its name to its settings, and matches no path. */
  readonly macro: boolean;
  readonly settings: readonly Setting[];
}

function ruleOf(line: string): Rule | undefined {
  const [, quoted, plain = "", rest = ""] = LINE.exec(line) ?? [];
  if (quoted === undefined && (plain === "" || plain.startsWith("#"))) return undefined;
  const settings = rest.split(/[ \t\r]+/u).flatMap((word) => (word ? [settingOf(word)] : []));
  if (quoted !== undefined) return { pattern: unquote(quoted), macro: false, settings };
  const macro = plain.startsWith(MACRO);
  return { pattern: macro ? plain.slice(MACRO.length) : bytesOf(plain), macro, settings };
}

function rulesOf(text: string) {
  return text
    .replace(/^\uFEFF/u, "")
    .split("\n")
    .flatMap((line) => ruleOf(line) ?? []);
}

/** The attributes of one path. A later file wins over an earlier one. */
export function attributesOf(
  path: string,
  files: readonly AttributesFile[],
  ignoreCase = false,
): ReadonlyMap<string, Value> {
  const fold = (text: string) =>
    ignoreCase ? text.replaceAll(/[A-Z]/gu, (letter) => letter.toLowerCase()) : text;
  const target = fold(bytesOf(path));
  const sources = [{ directory: "", text: BUILT_IN_MACRO }, ...files].map(
    ({ directory, text }) => ({ directory, rules: rulesOf(text) }),
  );
  const macros = new Map(
    sources
      .filter(({ directory }) => directory === "")
      .flatMap(({ rules }) => rules.filter(({ macro }) => macro))
      .map(({ pattern, settings }) => [pattern, settings]),
  );
  const found = new Map<string, Value>();
  // Git goes from the last setting to the first. A macro counts only if nothing later unsets it.
  const fill = (settings: readonly Setting[]) => {
    for (const [name, value] of settings.toReversed()) {
      if (found.has(name)) continue;
      found.set(name, value);
      if (value === true) fill(macros.get(name) ?? []);
    }
  };
  for (const { directory, rules } of sources.toReversed()) {
    const inside = fold(bytesOf(directory));
    for (const { pattern, macro, settings } of rules.toReversed()) {
      if (!macro && matches(fold(pattern), inside, target)) fill(settings);
    }
  }
  return found;
}
