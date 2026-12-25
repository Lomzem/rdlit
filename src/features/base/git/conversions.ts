import type { Conversion } from "../text.ts";
import type { Attributes } from "./attributes.ts";

const UTF_8 = /^(?:utf-?8)?$/iu;
const IDENT = /\$Id(?::[^\n$]*)?\$/u;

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
