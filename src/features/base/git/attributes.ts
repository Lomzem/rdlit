import { foldCase, matchesGlob } from "./pattern.ts";

type Value = string | boolean | undefined;
type Setting = readonly [name: string, value: Value];

export interface AttributesFile {
  /** From the repository root to the file, for example `rtl/regs`. Empty for the root. */
  readonly directory: string;
  readonly text: string;
}

export type Attributes = ReadonlyMap<string, Value>;

const MACRO = "[attr]";
const BUILT_IN_MACRO = `${MACRO}binary -diff -merge -text`;
/** Git leaves out a line with this many bytes or more. */
const TOO_LONG = 2048;
const LINE =
  /^[ \t\r]*(?!#)(?:"((?:[^"\\]|\\(?:[abfnrtv\\"]|[0-3][0-7]{2}))*)"|([^ \t\r]+))(.*)$/su;
const ESCAPE = /\\([0-7]{3}|.)/gsu;
const ESCAPES: Readonly<Record<string, string>> = {
  a: "\u0007",
  b: "\b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
};
const NAME = /^(?!-|builtin_)[-\w.]+$/u;

/** Git compares patterns byte by byte, so one letter can need several `?`. */
function bytesOf(text: string) {
  return Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join("");
}

function settingOf(word: string): Setting {
  const [, state = "", name = "", value] = /^([-!]?)([^=]*)(?:=(.*))?$/su.exec(word) ?? [];
  if (state === "") return [name, value ?? true];
  return [name, state === "-" ? false : undefined];
}

function unquote(text: string) {
  return text.replaceAll(ESCAPE, (_, code: string) =>
    code.length === 3 ? String.fromCharCode(Number.parseInt(code, 8)) : (ESCAPES[code] ?? code),
  );
}

interface Rule {
  readonly pattern: string;
  /** A macro gives its name to its settings, and matches no path. */
  readonly macro: boolean;
  readonly settings: readonly Setting[];
}

/** Undefined for a line that git leaves out. */
function ruleOf(line: string): Rule | undefined {
  if (line.length >= TOO_LONG) return undefined;
  const [, quoted, plain = "", rest = ""] = LINE.exec(line) ?? [];
  const pattern = quoted === undefined ? plain : unquote(quoted);
  const settings = rest.split(/[ \t\r]+/u).flatMap((word) => (word ? [settingOf(word)] : []));
  const macro = pattern.length > MACRO.length && pattern.startsWith(MACRO);
  const name = pattern.slice(MACRO.length);
  const names = [...settings.map(([setting]) => setting), ...(macro ? [name] : [])];
  if (pattern === "" || !names.every((known) => NAME.test(known))) return undefined;
  return { pattern: macro ? name : pattern, macro, settings };
}

function rulesOf(text: string) {
  return bytesOf(text.replace(/^\uFEFF/u, ""))
    .split("\n")
    .flatMap((line) => ruleOf(line.split("\0", 1)[0] ?? "") ?? []);
}

/** The attributes of one path. A later file wins over an earlier one. */
export function attributesOf(
  path: string,
  files: readonly AttributesFile[],
  ignoreCase: boolean,
): Attributes {
  const fold = (text: string) => (ignoreCase ? foldCase(text) : text);
  const target = fold(bytesOf(path));
  const matches = (pattern: string, directory: string) => {
    if (pattern.startsWith("!") || pattern.endsWith("/")) return false;
    const start = pattern.includes("/") ? directory.length : target.lastIndexOf("/") + 1;
    return matchesGlob(pattern.replace(/^\//u, ""), target.slice(start), ignoreCase);
  };
  const sources = [{ directory: "", text: BUILT_IN_MACRO }, ...files].map(
    ({ directory, text }) => ({
      directory: directory === "" ? "" : `${fold(bytesOf(directory))}/`,
      rules: rulesOf(text),
    }),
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
    for (const { pattern, macro, settings } of rules.toReversed()) {
      if (!macro && matches(pattern, directory)) fill(settings);
    }
  }
  return found;
}
