import { createMap, openSource, type Project } from "@lomzem/rdl";
import { withChanges, type Change } from "#features/documents";
import { change, preview } from "./change.ts";
import type { Columns } from "./columns.ts";
import type { MapEdit, Revert } from "./edits.ts";
import type { EnumFacts } from "./enum-facts.ts";
import { issuesOf, refusalOf, type Issue } from "./issues.ts";
import { packedBlank, packedOf, type Packed } from "./pack.ts";
import { withoutComments } from "./strings.ts";
import { Versions, type Compared, type Shown } from "./versions.ts";

/** What the page has, so that the Worker forgets the rest. */
interface Known {
  /** The number of the map that the page shows. */
  readonly map: number | undefined;
  /** The numbers of the older texts that the page compares with. */
  readonly bases: readonly number[];
}

/** A new Worker gets the whole text. Later, it gets only the changes. */
export type TextRequest = Known &
  ({ readonly text: string } | { readonly changes: readonly Change[] }) & {
    /** For the map of this text. The page counts, because a new Worker would start again. */
    readonly number: number;
    /** The page has no map yet, so an incomplete one is better than none. */
    readonly partial: boolean;
    /** What to change in this text. The answer then belongs to the changed text. */
    readonly edits?: readonly (MapEdit | Revert)[];
  };

/** An older text to compare with, which gets this number. */
export interface BaseRequest extends Known {
  readonly base: number;
  readonly text: string;
}

/** Something that takes too long to find for each map, so the page asks when the user needs it. */
export interface Question {
  /** The enums for a field, or how many assignments a deletion of some nodes takes with it. */
  readonly about: "enums" | "resets" | "assignments";
  /** Where the field or the nodes are in the columns of the map that the page shows. */
  readonly places: readonly number[];
}

export type Request = TextRequest | BaseRequest | (Known & Question);

type Asked = Pick<TextRequest, "number" | "partial">;

export interface Reading {
  /** Without a map, the page keeps the one it has. */
  readonly shown: Shown | undefined;
  readonly issues: readonly Issue[];
  /** What the edits of the request do to the text. */
  readonly changes?: readonly Change[];
  /** How many assignments went with what the edits deleted. */
  readonly assignments?: number;
}

export interface BaseReading {
  readonly base: number;
  /** A text with an error has none, because its map would tell of differences that are not there. */
  readonly columns: Columns | undefined;
  readonly issues: readonly Issue[];
  /** Nothing if this Worker did not make the map that the page shows. */
  readonly compared: readonly Compared[];
}

export type Fact = { readonly enums: EnumFacts } | { readonly assignments: number };

export interface FactReading {
  /** Nothing if this Worker did not make the map that the page shows. */
  readonly fact: Fact | undefined;
}

export type Answer = Reading | BaseReading | FactReading | { readonly refused: string };

/** Asks what the edits do to a declaration, without a map. */
export interface PreviewRequest {
  readonly declaration: string;
  readonly edits: readonly MapEdit[];
}

function isBlank(text: string) {
  return withoutComments(text).trim() === "";
}

/** A text without a statement has no top, and so no map of the library. */
const NO_REGISTERS = createMap({ complete: true, roots: [] });

/** The map of a text and its errors. With `partial`, an error does not take the map away. */
function readProject(
  text: string,
  open: () => Project | string,
  { partial, previous }: { readonly partial: boolean; readonly previous: Packed | undefined },
) {
  if (isBlank(text)) return { packed: packedBlank(NO_REGISTERS), issues: [] };
  const project = open();
  if (typeof project === "string") return { packed: undefined, issues: [refusalOf(project)] };
  const analyzed = project.analyze(project.configurations[0]?.id ?? "");
  if (!analyzed.ok) return { packed: undefined, issues: [refusalOf(analyzed.error.message)] };
  const { value } = analyzed;
  const [source] = project.documents;
  const issues = source ? issuesOf(source, value.diagnostics) : [];
  const shows = value.status !== "failed" && (issues.length === 0 || partial);
  return { packed: shows ? packedOf(project, value, previous) : undefined, issues };
}

interface Opened {
  readonly text: string;
  readonly project: Project;
}

/** Reads and changes each text of one document. A project keeps its map, so none is read twice. */
export function startReader() {
  let text = "";
  const versions = new Versions();
  /** The last map without errors. */
  let last: Packed | undefined;
  let known: Opened | undefined;
  /** The text that came as a whole, and later the last base. A last save is most often one of both. */
  let whole: Opened | undefined;

  /** A text that the library does not take gives its reason. */
  function open() {
    if (known?.text === text) return known.project;
    const opened = openSource(text, { previous: known?.project });
    if (!opened.ok) return opened.error.message;
    known = { text, project: opened.value };
    return opened.value;
  }

  /** The page takes one difference back at a time. */
  function revertText(revert: Revert, asked: Asked): Answer {
    let made: Answer = { refused: "Source changed" };
    for (const undo of versions.undos(revert)) {
      made = changeText([undo], asked, revert);
      if (!("refused" in made)) return made;
    }
    return made;
  }

  /** Prepares the edits for the text of the last request. */
  function changeText(
    edits: readonly MapEdit[],
    { number, partial }: Asked,
    revert?: Revert,
  ): Answer {
    const project = open();
    if (typeof project === "string") return { refused: "Not valid here" };
    const prepared = change(project, edits, { previous: last, isRevert: revert !== undefined });
    if (typeof prepared === "string") return { refused: prepared };
    const { changes, analysis, packed, assignments } = prepared;
    // The page can drop this answer, so `text` stays. The next request brings the changes if not.
    known = { text: withChanges(text, changes), project: prepared.project };
    const [source] = prepared.project.documents;
    const issues = source ? issuesOf(source, analysis.diagnostics) : [];
    if (packed && issues.length === 0) last = packed;
    const shows = packed && (issues.length === 0 || partial);
    const shown = shows ? versions.show(number, packed) : undefined;
    if (!revert) return { changes, shown, issues, assignments };
    const refused = shown ? versions.refusalOf(revert, shown) : "Errors in source";
    return refused === undefined ? { changes, shown, issues } : { refused };
  }

  function read(request: TextRequest): Reading {
    text = "text" in request ? request.text : withChanges(text, request.changes);
    const { packed, issues } = readProject(text, open, {
      partial: request.partial,
      previous: last,
    });
    if ("text" in request) whole = known;
    if (packed && issues.length === 0) last = packed;
    return { shown: packed && versions.show(request.number, packed), issues };
  }

  function readBase({ base, text: older, map }: BaseRequest): BaseReading {
    const same = [known, whole].find((one) => one?.text === older);
    if (same) whole = same;
    const openOlder = () => {
      if (same) return same.project;
      const opened = openSource(older, { previous: known?.project });
      return opened.ok ? opened.value : opened.error.message;
    };
    const { packed, issues } = readProject(older, openOlder, {
      partial: false,
      previous: same && last,
    });
    const compared = packed ? versions.add(base, packed, map) : [];
    return { base, columns: packed?.columns, issues, compared };
  }

  function answer(request: Request): Answer {
    versions.keep(request.map, request.bases);
    if ("base" in request) return readBase(request);
    if ("about" in request) return { fact: versions.factFor(request.map, request) };
    if (!request.edits) return read(request);
    text = "text" in request ? request.text : withChanges(text, request.changes);
    const { edits } = request;
    const [revert] = edits.filter((edit) => edit.kind === "revert");
    return revert
      ? revertText(revert, request)
      : changeText(
          edits.filter((edit) => edit.kind !== "revert"),
          request,
        );
  }

  return { answer };
}

export function previewOf({ declaration, edits }: PreviewRequest): readonly Change[] {
  const opened = openSource(declaration);
  return opened.ok ? preview(opened.value, edits) : [];
}
