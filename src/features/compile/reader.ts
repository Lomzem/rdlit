import { openSource, type Analysis, type Project } from "@lomzem/rdl";
import type { Change } from "#features/document";
import { change, preview } from "./change.ts";
import type { Columns } from "./columns.ts";
import type { MapEdit } from "./edits.ts";
import { issuesOf, type Issue } from "./issues.ts";
import { pack } from "./pack.ts";

/** A new Worker gets the whole text. Later, it gets only the changes. */
export type Request = ({ readonly text: string } | { readonly changes: readonly Change[] }) & {
  /** The page has no map yet, so an incomplete one is better than none. */
  readonly partial: boolean;
  /** What to change in this text. The answer then belongs to the changed text. */
  readonly edits?: readonly MapEdit[];
};

export interface Reading {
  /** Without a map, the page keeps the one it has. */
  readonly columns: Columns | undefined;
  readonly issues: readonly Issue[];
  /** What the edits of the request do to the text. */
  readonly changes?: readonly Change[];
}

export type Answer = Reading | { readonly refused: string };

/** Asks what the edits do to a declaration, without a map. */
export interface PreviewRequest {
  readonly declaration: string;
  readonly edits: readonly MapEdit[];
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

function analysisOf(project: Project | undefined): Analysis | undefined {
  const [configuration] = project?.configurations ?? [];
  const analysis = configuration && project?.analyze(configuration.id);
  return analysis?.ok ? analysis.value : undefined;
}

/** Reads and changes each text of one document. A project keeps its map, so none is read twice. */
export function startReader() {
  let text = "";
  let known: { readonly text: string; readonly project: Project } | undefined;

  function open() {
    if (known?.text === text) return known.project;
    const opened = openSource(text);
    known = opened.ok ? { text, project: opened.value } : undefined;
    return known?.project;
  }

  /** Prepares the edits for the text of the last request. */
  function changeText(edits: readonly MapEdit[], partial: boolean): Answer {
    const project = open();
    if (!project) return { refused: "Not in source" };
    const prepared = change(project, edits);
    if (typeof prepared === "string") return { refused: prepared };
    const { changes, analysis, columns } = prepared;
    // The page can drop this answer, so `text` stays. The next request brings the changes if not.
    known = { text: changed(text, changes), project: prepared.project };
    const [source] = prepared.project.documents;
    const issues = source ? issuesOf(source, analysis.diagnostics) : [];
    return { changes, columns: issues.length === 0 || partial ? columns : undefined, issues };
  }

  function update(request: Request) {
    text = "text" in request ? request.text : changed(text, request.changes);
  }

  function read(request: Request): Reading {
    update(request);
    if (isBlank(text)) return { columns: pack({ roots: [] }), issues: [] };
    const project = open();
    const analysis = analysisOf(project);
    const [source] = project?.documents ?? [];
    const issues = source && analysis ? issuesOf(source, analysis.diagnostics) : [];
    const map = analysis?.status === "failed" ? undefined : analysis?.map;
    const shows = map && (issues.length === 0 || request.partial);
    return { columns: shows ? pack(map) : undefined, issues };
  }

  function answer({ edits, ...request }: Request): Answer {
    if (!edits) return read(request);
    update(request);
    return changeText(edits, request.partial);
  }

  return { read, answer };
}

export function previewOf({ declaration, edits }: PreviewRequest): readonly Change[] {
  const opened = openSource(declaration);
  return opened.ok ? preview(opened.value, edits) : [];
}
