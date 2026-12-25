import type { Reason } from "../errors.ts";

/** The last value of each setting, by `section.name` or `section.subsection.name`. */
type Config = ReadonlyMap<string, string>;

export interface Settings {
  /** Undefined when only an included file can tell. The browser cannot read that one. */
  readonly replaceRefs: boolean | undefined;
  readonly ignoreCase: boolean;
  readonly precomposeUnicode: boolean;
  /** Undefined when only the settings of the user can tell. */
  readonly autoCrlf: boolean | undefined;
  /** A setting names another file with settings or attributes, which the browser cannot read. */
  readonly elsewhere: boolean;
}

/** https://git-scm.com/docs/repository-version#_version_1 */
const KNOWN_EXTENSIONS =
  /^extensions\.(?:noop|noop-v1|partialclone|preciousobjects|worktreeconfig|relativeworktrees|objectformat|refstorage)$/u;
/** Git refuses these in version 0, and ignores there what it does not know. */
const VERSION_1_EXTENSIONS =
  /^extensions\.(?:noop-v1|objectformat|compatobjectformat|refstorage|relativeworktrees|submodulepathconfig)$/u;
/** Git does not look into an included file for the format or for `core.worktree`. */
const INCLUDE = /^include(?:if\..*)?\.path$/su;
const BOOLEANS = [
  "extensions.worktreeconfig",
  "core.usereplacerefs",
  "core.ignorecase",
  "core.precomposeunicode",
];
const NUMBER = /^[+-]?(?:0x[\da-f]+|\d+)[kmg]?$/iu;

// Git knows only these as space.
const BLANK = "[ \\t\\r]";
const SPACE = /[ \t\r\n]*/uy;
const COMMENT = /[#;][^\n]*/uy;
const SECTION = new RegExp(
  `\\[(?:([A-Za-z\\d.-]+)|([A-Za-z\\d.-]*)${BLANK}+"((?:[^"\\\\\\n]|\\\\[^\\n])*)")\\]`,
  "uy",
);
const NAME = /([a-z][a-z\d-]*)[ \t]*/iuy;
const PIECE = /([ \t\r]+)|([#;][^\n]*)|\\(?:(\n|$)|([tbn\\"]))|(")|([^\n\\"#; \t\r]+)/uy;
const QUOTED = /([^"\\\n]+)|\\(?:(\n)|([tbn\\"]))/uy;
const ESCAPES: Readonly<Record<string, string>> = { n: "\n", t: "\t", b: "\b" };

class Reader {
  #position = 0;

  constructor(readonly text: string) {}

  get done() {
    return this.#position >= this.text.length;
  }

  take(pattern: RegExp) {
    pattern.lastIndex = this.#position;
    const found = pattern.exec(this.text);
    if (found) this.#position = pattern.lastIndex;
    return found;
  }

  skip(character: string) {
    if (this.text[this.#position] !== character) return false;
    this.#position += 1;
    return true;
  }
}

function quotedIn(reader: Reader): string | undefined {
  let value = "";
  while (!reader.skip('"')) {
    const [whole, plain, , escaped] = reader.take(QUOTED) ?? [];
    if (whole === undefined) return undefined;
    value += plain ?? (escaped === undefined ? "" : (ESCAPES[escaped] ?? escaped));
  }
  return value;
}

/** The value up to the end of its line, or undefined for one that git refuses. */
function valueIn(reader: Reader) {
  let value = "";
  // Space counts only between two other pieces. The end of a continued line is one of them.
  let space = "";
  while (!reader.done && !reader.skip("\n")) {
    const [whole, blank, comment, continued, escaped, quote, plain] = reader.take(PIECE) ?? [];
    if (whole === undefined) return undefined;
    if (blank !== undefined && value !== "") space += blank;
    if (blank !== undefined || comment !== undefined) continue;
    const kept = continued === undefined ? (plain ?? ESCAPES[escaped ?? ""] ?? escaped) : "";
    const piece = quote === undefined ? kept : quotedIn(reader);
    if (piece === undefined) return undefined;
    value += space + piece;
    space = "";
  }
  return value;
}

function sectionOf([, plain, name = "", subsection]: RegExpExecArray) {
  if (plain !== undefined) return `${plain.toLowerCase()}.`;
  return `${name.toLowerCase()}.${subsection?.replaceAll(/\\(.)/gsu, "$1")}.`;
}

/** Undefined for a file that git refuses. */
export function parseConfig(text: string): Config | undefined {
  // Git ends a value at this byte, and nothing healthy has one.
  if (text.includes("\0")) return undefined;
  const settings = new Map<string, string>();
  const reader = new Reader(text.replace(/^\uFEFF/u, "").replaceAll("\r\n", "\n"));
  let section = "";
  while (true) {
    reader.take(SPACE);
    if (reader.done) return settings;
    if (reader.take(COMMENT)) continue;
    const header = reader.take(SECTION);
    if (header) {
      section = sectionOf(header);
      continue;
    }
    const [, name] = reader.take(NAME) ?? [];
    if (name === undefined) return undefined;
    const bare = reader.done || reader.skip("\n");
    if (!bare && !reader.skip("=")) return undefined;
    const value = bare ? "true" : valueIn(reader);
    if (value === undefined) return undefined;
    settings.set(section + name.toLowerCase(), value);
  }
}

function booleanOf(value: string) {
  if (/^(?:true|yes|on)$/iu.test(value)) return true;
  if (/^(?:false|no|off|)$/iu.test(value)) return false;
  return NUMBER.test(value) ? /[1-9a-f]/iu.test(value.replace(/0x/iu, "")) : undefined;
}

function formatRefusal(config: Config): Reason | undefined {
  const version = config.get("core.repositoryformatversion") ?? "0";
  if (!/^\d+$/u.test(version)) return "damaged";
  const extensions = [...config.keys()].filter((key) => key.startsWith("extensions."));
  const refused = extensions.some((key) =>
    Number(version) === 0 ? VERSION_1_EXTENSIONS.test(key) : !KNOWN_EXTENSIONS.test(key),
  );
  if (Number(version) > 1 || refused) return "unsupported-format";
  const objects = config.get("extensions.objectformat") ?? "sha1";
  if (objects !== "sha1") return objects === "sha256" ? "sha256" : "unsupported-format";
  const refs = config.get("extensions.refstorage") ?? "files";
  if (refs !== "files") return refs === "reftable" ? "reftable" : "unsupported-format";
  return undefined;
}

/** What the settings mean here, or the reason to refuse the repository. */
export function settingsOf(config: Config): Settings | Reason {
  const refusal = formatRefusal(config);
  if (refusal !== undefined) return refusal;
  if (config.has("core.worktree")) return "linked";
  const autoCrlf = config.get("core.autocrlf")?.toLowerCase();
  const converts = autoCrlf === "input" || isTrue(config, "core.autocrlf");
  const refused = BOOLEANS.some((name) => booleanOf(config.get(name) ?? "") === undefined);
  if (refused || (autoCrlf !== "input" && booleanOf(autoCrlf ?? "") === undefined))
    return "damaged";
  const includes = [...config.keys()].some((key) => INCLUDE.test(key));
  const replaceRefs = !config.has("core.usereplacerefs") || isTrue(config, "core.usereplacerefs");
  return {
    replaceRefs: includes ? undefined : replaceRefs,
    ignoreCase: isTrue(config, "core.ignorecase"),
    precomposeUnicode: isTrue(config, "core.precomposeunicode"),
    autoCrlf: autoCrlf === undefined ? undefined : converts,
    elsewhere: includes || config.has("core.attributesfile"),
  };
}

export function isTrue(config: Config, name: string) {
  return booleanOf(config.get(name) ?? "") === true;
}
