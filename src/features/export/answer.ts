import { openSource, toJson, toMarkdown, type RegisterMap } from "@lomzem/rdl";
import { MOST_ROWS, toCsv } from "./csv.ts";

export type Format = "json" | "csv";

export interface Request {
  readonly text: string;
  readonly format: Format;
}

export type Answer = { readonly file: Blob } | { readonly refusal: string };

const TOO_LONG = `More than ${MOST_ROWS.toLocaleString("en-US")} rows`;

function refuse(message: string): Answer {
  return { refusal: message.replace(/\.$/u, "") };
}

function fileOf(map: RegisterMap, format: Format): Answer {
  // `toJson` takes an incomplete map too, but every other export of the library says why not.
  const refused = map.complete ? undefined : toMarkdown(map);
  if (refused?.ok === false) return refuse(refused.error.message);
  if (format === "json") {
    const text = `${JSON.stringify(toJson(map), undefined, 2)}\n`;
    return { file: new Blob([text], { type: "application/json" }) };
  }
  const table = toCsv(map);
  return table === undefined ? refuse(TOO_LONG) : { file: new Blob([table], { type: "text/csv" }) };
}

export function answer({ text, format }: Request): Answer {
  const opened = openSource(text);
  if (!opened.ok) return refuse(opened.error.message);
  const analyzed = opened.value.analyze(opened.value.configurations[0]?.id ?? "");
  if (!analyzed.ok) return refuse(analyzed.error.message);
  const { value } = analyzed;
  if (value.status !== "failed") return fileOf(value.map, format);
  return refuse(value.diagnostics.find(({ severity }) => severity === "error")?.message ?? "");
}
