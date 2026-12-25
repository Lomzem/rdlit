import { countUpTo } from "./sheet.ts";

const HAS_DEFAULT = /\bdefault\b[^;]*\bregwidth\b/u;
const TOKENS =
  /\/\/[^\n]*|\/\*.*?\*\/|"(?:\\.|[^"\\])*"|[{}]|\bdefault\s+regwidth\s*=(?<value>[^;]*);/gsu;

/** A part of the text between two braces, or all of it. */
interface Scope {
  readonly from: number;
  to: number;
  width: number | undefined;
}

function numberIn(text: string) {
  const { size, digits } = /^(?<size>\d+'h)?(?<digits>[\w]+)$/u.exec(text.trim())?.groups ?? {};
  const value = Number(`${size === undefined ? "" : "0x"}${digits?.replaceAll("_", "")}`);
  return value > 0 ? value : undefined;
}

function scopesIn(text: string) {
  const all: Scope[] = [{ from: 0, to: text.length, width: undefined }];
  const open = [...all];
  for (const match of text.matchAll(TOKENS)) {
    const [token] = match;
    const { value } = match.groups ?? {};
    const around = open.at(-1);
    if (token === "{") {
      const scope = { from: match.index, to: text.length, width: undefined };
      all.push(scope);
      open.push(scope);
    } else if (token === "}" && around && open.length > 1) {
      around.to = match.index;
      open.pop();
    } else if (value !== undefined && around) {
      around.width = numberIn(value);
    }
  }
  return all;
}

/**
 * The bits of a register without a width, in the body of each of these definitions. The text gives
 * them with `default regwidth`. Empty if it does not, because then they are 32 everywhere.
 */
export function newWidths(text: string, definitions: readonly number[]): Uint32Array {
  if (!HAS_DEFAULT.test(text)) return new Uint32Array();
  const scopes = scopesIn(text);
  const starts = scopes.map(({ from }) => from);
  const defaults = scopes.filter(({ width }) => width !== undefined);
  return Uint32Array.from(definitions, (start) => {
    // The first brace after the start opens the body.
    const body = start < 0 ? 0 : (starts[countUpTo(starts, start)] ?? 0);
    return defaults.findLast(({ from, to }) => from <= body && body <= to)?.width ?? 32;
  });
}
