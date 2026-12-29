import {
  apply,
  prepare,
  type Analysis,
  type EditCandidate,
  type EditCommand,
  type Project,
} from "@lomzem/rdl";
import type { Change } from "#features/documents";
import { deletionOf } from "./deletions.ts";
import { moved } from "./drift.ts";
import { commandsOf, FOLDER, instancesFor, STALE, type MapEdit, type SimpleEdit } from "./edits.ts";
import { hasResetMember } from "./enum-facts.ts";
import { enumStep } from "./enums.ts";
import { enumStray } from "./enum-strays.ts";
import { packedOf, type Packed } from "./pack.ts";
import { commandRefusal, errorRefusal } from "./refusals.ts";
import { Sheet, timesText } from "./sheet.ts";
import { movedReason, strayOf } from "./strays.ts";

export interface Prepared {
  readonly project: Project;
  readonly analysis: Analysis;
  readonly changes: readonly Change[];
  readonly packed: Packed | undefined;
  /** How many assignments went with what the edits deleted. */
  readonly assignments: number;
}

function errorsOf({ diagnostics }: Analysis) {
  return diagnostics.filter(({ severity }) => severity === "error");
}

/** The last change in the text comes first, so its offsets hold after each earlier one. */
export function changesOf({ edits }: EditCandidate): readonly Change[] {
  return edits.map(({ start, end, text }) => ({ from: start, to: end, insert: text })).toReversed();
}

interface Step {
  readonly project: Project;
  readonly changes: readonly Change[];
  readonly assignments?: number;
}

/** These commands find their target in the map. The other ones need only the text. */
const NEED_MAP: ReadonlySet<EditCommand["kind"]> = new Set(["rename", "setInstanceProperty"]);

function run(project: Project, commands: readonly EditCommand[]) {
  const needsMap = commands.some(({ kind }) => NEED_MAP.has(kind));
  return prepare(project, commands, needsMap ? undefined : { mode: "sourceOnly" });
}

function made(project: Project, candidate: EditCandidate): Step | string {
  const next = apply(project, candidate, "draft");
  return next.ok ? { project: next.value, changes: changesOf(candidate) } : "Not valid here";
}

function deleted(project: Project, analysis: Analysis, edits: readonly MapEdit[]): Step | string {
  const targets = instancesFor(project, edits);
  if (typeof targets === "string") return targets;
  const deletion = deletionOf(project, analysis, [...targets.keys()]);
  if (typeof deletion === "string") return deletion;
  const { commands, assignments } = deletion;
  const isTold = edits.every(
    (edit) =>
      edit.kind !== "delete" || edit.assignments === undefined || edit.assignments === assignments,
  );
  if (!isTold)
    return assignments === 0 ? STALE : `Also deletes ${timesText("assignment", assignments)}`;
  const prepared = run(project, commands);
  if (!prepared.ok) return commandRefusal(prepared.error, edits);
  const step = made(project, prepared.value);
  return typeof step === "string" ? step : { ...step, assignments };
}

function isSimple(edit: MapEdit): edit is SimpleEdit {
  return edit.kind !== "delete" && edit.kind !== "enum";
}

function edited(project: Project, analysis: Analysis, edits: readonly MapEdit[]): Step | string {
  const [first] = edits;
  if (first?.kind === "enum") return enumStep(project, analysis, first);
  const simple = edits.filter(isSimple);
  if (simple.length < edits.length) return deleted(project, analysis, edits);
  const commands = commandsOf(project, simple, analysis);
  if (typeof commands === "string") return commands;
  const prepared = run(project, commands);
  return prepared.ok ? made(project, prepared.value) : commandRefusal(prepared.error, edits);
}

function partial(command: EditCommand): EditCommand {
  return command.kind === "rename" ? { ...command, partial: true } : command;
}

/** Why a register is not at the address that the page told, or `undefined`. */
function misplaced(edit: MapEdit, sheet: Sheet, changes: readonly Change[]) {
  if ((edit.kind !== "offset" && edit.kind !== "addRegister") || !edit.at) return undefined;
  const { at, address } = edit;
  const own = moved(at.own, changes);
  const found = own && sheet.useAt(own.from, at);
  if (!found || address === undefined) return undefined;
  const isNew = edit.kind === "addRegister";
  const members = isNew ? sheet.membersOf(sheet.parent(found.node)) : [];
  const node = isNew ? members.find((one) => sheet.name(one) === edit.name) : found.node;
  if (node === undefined || sheet.address(node) === address) return undefined;
  return movedReason(sheet.name(node), sheet.address(node));
}

/** Another part of the text can set the same value again, and that one wins. */
function hasEffect(edit: MapEdit, sheet: Sheet, changes: readonly Change[], packed: Packed) {
  if (edit.kind === "delete" || edit.kind === "restore" || edit.kind === "assign") {
    return true;
  }
  // The comparison of the maps tells it for an enum.
  if (edit.kind === "addField" || edit.kind === "addRegister" || edit.kind === "enum") return true;
  const own = moved(edit.at.own, changes);
  const name = edit.kind === "name" ? edit.name : edit.at.name;
  const found = own && sheet.useAt(own.from, { around: edit.at.around, name });
  if (!found) return false;
  const { node, field: index } = found;
  const field = index < 0 ? undefined : sheet.field(node, index);
  if (edit.kind === "name") {
    return sheet.nameOf(found) === edit.name;
  }
  if (edit.kind === "offset") {
    return edit.offset === undefined ? !sheet.isPlaced(node) : sheet.offset(node) === edit.offset;
  }
  if (edit.kind === "bits") {
    const bits = field && sheet.numbered(node, field);
    return bits?.msb === edit.to.msb && bits.lsb === edit.to.lsb;
  }
  if (edit.kind === "reset") {
    if (typeof edit.value !== "object")
      return field?.reset === edit.value && field?.resetSource === "";
    const definition = moved(edit.value.definition, changes);
    return (
      !!definition && hasResetMember(packed, sheet.fieldPlace(found), { ...edit.value, definition })
    );
  }
  if (edit.kind === "software") return field?.software === edit.to;
  if (edit.kind === "folder") {
    const { path } = edit;
    if (path.length > 0) return sheet.folder(node) === path.join(" / ");
    return !sheet.settings(found).has(FOLDER);
  }
  return hasSetting(edit, field?.hardware, sheet.settings(found).get(edit.property));
}

function hasSetting(
  { property, value }: Extract<MapEdit, { kind: "property" }>,
  hardware: string | undefined,
  shown: string | undefined,
) {
  if (property === "hw")
    return typeof value === "object" && "word" in value && value.word === hardware;
  if (value === undefined) return shown === undefined;
  if (typeof value !== "object") return shown === value.toString();
  // A text of more than one line has the line breaks of the file.
  return shown?.replaceAll("\r\n", "\n") === ("text" in value ? value.text : value.word);
}

interface Options {
  /** The last map, to keep what did not change. */
  readonly previous?: Packed | undefined;
  /** A comparison tells what the edits did, so nothing else has to look for it. */
  readonly isRevert?: boolean;
}

/** Refuses the edits of the library that would break the text or not change the map as asked. */
export function change(
  project: Project,
  edits: readonly MapEdit[],
  { previous, isRevert = false }: Options = {},
): Prepared | string {
  const [configuration] = project.configurations;
  const before = configuration && project.analyze(configuration.id);
  if (!configuration || !before?.ok) return "Not in source";
  const step = edited(project, before.value, edits);
  if (typeof step === "string") return step;
  const { changes, assignments = 0 } = step;
  const after = step.project.analyze(configuration.id);
  if (!after.ok) return "Not valid here";
  const analysis = after.value;
  const known = new Set(errorsOf(before.value).map(({ message }) => message));
  const added = errorsOf(analysis).find(({ message }) => !known.has(message));
  if (added) return errorRefusal(added, edits);
  if (analysis.status === "failed") {
    return { project: step.project, analysis, changes, packed: undefined, assignments };
  }
  const packed = packedOf(step.project, analysis, previous);
  if (isRevert) return { project: step.project, analysis, changes, packed, assignments };
  if (before.value.status !== "failed") {
    const { map } = before.value;
    const [first] = edits;
    const stray =
      strayOf(map, analysis.map, edits) ??
      (first?.kind === "enum" ? enumStray(map, analysis.map, first) : undefined);
    if (stray !== undefined) return stray;
  }
  const sheet = new Sheet(packed.columns);
  const other = edits.map((edit) => misplaced(edit, sheet, changes)).find(Boolean);
  if (other !== undefined) return other;
  if (!edits.every((edit) => hasEffect(edit, sheet, changes, packed))) return "Set elsewhere";
  return { project: step.project, analysis, changes, packed, assignments };
}

/** What the edits make of a part of the text that stands alone. It has no other declarations. */
export function preview(project: Project, edits: readonly MapEdit[]): readonly Change[] {
  const commands = commandsOf(project, edits.filter(isSimple));
  if (typeof commands === "string") return [];
  const prepared = prepare(project, commands.map(partial));
  return prepared.ok ? changesOf(prepared.value) : [];
}
