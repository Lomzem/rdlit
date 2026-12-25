import type { LineEnds } from "../text.ts";
import type { attributesOf } from "./attributes.ts";
import { isTrue, type Config } from "./config.ts";

function autoCrlf(config: Config) {
  const value = config.get("core.autocrlf");
  if (value !== undefined) return value.toLowerCase() === "input" || isTrue(value);
  return undefined;
}

/** https://git-scm.com/docs/gitattributes#_text */
export function lineEndsOf(
  text: string,
  attributes: ReturnType<typeof attributesOf>,
  config: Config,
): LineEnds {
  const known = [attributes.get("text"), attributes.get("crlf")].find(
    (value) => typeof value === "boolean" || value === "input" || value === "auto",
  );
  if (known === false) return "compared";
  const eol = attributes.get("eol");
  if (known === true || known === "input") return "ignored";
  if (known === undefined && (eol === "lf" || eol === "crlf")) return "ignored";
  // Git converts automatically only what looks like text and has no CRLF in the repository yet.
  if (/\r|\0/u.test(text)) return "compared";
  if (known === "auto") return "ignored";
  const auto = autoCrlf(config);
  if (auto === undefined) return "unsettled";
  return auto ? "ignored" : "compared";
}
