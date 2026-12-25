import type { Conversion, LineEnds } from "../text.ts";
import type { Attributes } from "./attributes.ts";
import type { Settings } from "./config.ts";

const TEXT = new Set<unknown>([true, false, "input", "auto"]);
const EOL = new Set<unknown>(["lf", "crlf"]);
const UTF_8 = /^(?:utf-?8)?$/iu;
const IDENT = /\$Id(?::[^\n$]*)?\$/u;

/** https://git-scm.com/docs/gitattributes#_text */
export function lineEndsOf(
  text: string,
  attributes: Attributes,
  { autoCrlf, elsewhere }: Settings,
): LineEnds {
  // Git converts the working file, but not the committed text, so the two always differ.
  if (text.includes("\r\n")) return "compared";
  const own = attributes.get("text");
  // `text` wins over all that another file can say.
  if (elsewhere && !TEXT.has(own)) return "unsettled";
  const known = [own, attributes.get("crlf")].find((value) => TEXT.has(value));
  if (known === false) return "compared";
  if (known === true || known === "input") return "ignored";
  if (known === undefined && EOL.has(attributes.get("eol"))) return "ignored";
  // Git converts automatically only what looks like text.
  if (/\r|\0/u.test(text)) return "compared";
  if (known === "auto") return "ignored";
  if (autoCrlf === undefined) return "unsettled";
  return autoCrlf ? "ignored" : "compared";
}

/** https://git-scm.com/docs/gitattributes#_checking_out_and_checking_in */
export function conversionsOf(text: string, attributes: Attributes): readonly Conversion[] {
  const encoding = attributes.get("working-tree-encoding");
  const filter = attributes.get("filter");
  return [
    ...(typeof encoding === "string" && !UTF_8.test(encoding) ? (["encoding"] as const) : []),
    ...(attributes.get("ident") === true && IDENT.test(text) ? (["ident"] as const) : []),
    ...(typeof filter === "string" && !/^(?:lfs)?$/u.test(filter) ? (["filter"] as const) : []),
  ];
}
