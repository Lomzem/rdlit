export type Config = ReadonlyMap<string, string>;

const SECTION = /^\s*\[\s*([\w.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]/u;
const SETTING = /^\s*([a-z][a-z\d-]*)\s*(?:=(.*))?$/isu;
const VALUE = /"((?:[^"\\]|\\.)*)"|\\(.)|([#;].*)|([^"\\#;]+)/gsu;
const ESCAPES: Readonly<Record<string, string>> = { n: "\n", t: "\t", b: "\b" };

function unescape(text: string) {
  return text.replaceAll(/\\(.)/gsu, (_, letter: string) => ESCAPES[letter] ?? letter);
}

function valueOf(raw: string) {
  let value = "";
  let kept = 0;
  for (const [, quoted, escaped, comment, plain] of raw.trim().matchAll(VALUE)) {
    if (comment !== undefined) break;
    if (plain === undefined) {
      value += quoted === undefined ? unescape(`\\${escaped}`) : unescape(quoted);
      kept = value.length;
    } else {
      value += plain;
    }
  }
  return value.slice(0, kept) + value.slice(kept).trimEnd();
}

/** The last value of each setting, under `section.name` or `section.subsection.name`. */
export function parseConfig(text: string): Config {
  const settings = new Map<string, string>();
  let section = "";
  for (const line of text.replaceAll("\r\n", "\n").replaceAll("\\\n", "").split("\n")) {
    const header = SECTION.exec(line);
    if (header) {
      const [, name = "", subsection] = header;
      section = name.toLowerCase() + (subsection === undefined ? "" : `.${unescape(subsection)}`);
    }
    const [, name, value] = SETTING.exec(line.slice(header?.[0].length ?? 0)) ?? [];
    if (name === undefined) continue;
    settings.set(`${section}.${name.toLowerCase()}`, value === undefined ? "true" : valueOf(value));
  }
  return settings;
}

export function isTrue(value: string | undefined) {
  return value !== undefined && /^(?:true|yes|on|[+-]?0*[1-9]\d*[kmg]?)$/iu.test(value);
}
