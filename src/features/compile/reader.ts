import { openSource, type Project } from "@lomzem/rdl";
import type { Change } from "#features/documents";
import type { Columns } from "./columns.ts";
import { differencesOf } from "./differences.ts";
import { issuesOf, refusalOf, type Issue } from "./issues.ts";
import { pack } from "./pack.ts";

/** A new Worker gets the whole text. Later, it gets only the changes. */
export type Request = ({ readonly text: string } | { readonly changes: readonly Change[] }) & {
  /** The page has no map yet, so an incomplete one is better than none. */
  readonly partial: boolean;
};

export interface Answer {
  /** Without a map, the page keeps the one it has. */
  readonly columns: Columns | undefined;
  readonly issues: readonly Issue[];
}

const COMMENTS = /\/\*.*?\*\/|\/\/[^\n]*/gsu;

function isBlank(text: string) {
  return text.replaceAll(COMMENTS, "").trim() === "";
}

function changed(text: string, changes: readonly Change[]) {
  return changes.reduce(
    (before, { from, to, insert }) => before.slice(0, from) + insert + before.slice(to),
    text,
  );
}

/** Reads each text of one document. It keeps the last project, which a later one can start from. */
export function startReader() {
  let text = "";
  let project: Project | undefined;

  function analyze() {
    const opened = openSource(text);
    project = opened.ok ? opened.value : undefined;
    return opened.ok ? opened.value.analyze(opened.value.configurations[0]?.id ?? "") : opened;
  }

  return (request: Request): Answer => {
    text = "text" in request ? request.text : changed(text, request.changes);
    if (isBlank(text)) return { columns: pack({ roots: [] }), issues: [] };
    const analyzed = analyze();
    if (!analyzed.ok) return { columns: undefined, issues: [refusalOf(analyzed.error.message)] };
    const { value } = analyzed;
    const [source] = project?.documents ?? [];
    const issues = source ? issuesOf(source, value.diagnostics) : [];
    const map = value.status === "failed" ? undefined : value.map;
    const shows = map && (issues.length === 0 || request.partial);
    return { columns: shows ? pack(map, differencesOf(value.diagnostics)) : undefined, issues };
  };
}
