import {
  apply,
  openSource,
  prepare,
  type Analysis,
  type EditCandidate,
  type EditCommand,
  type Project,
} from "@lomzem/rdl";
import type { Change } from "#features/documents";
import { deletionAt, deletionOf } from "./deletions.ts";
import { moved, withChanges } from "./drift.ts";
import { commandsOf, FOLDER, instancesFor, type MapEdit } from "./edits.ts";
import { packedOf, type Packed } from "./pack.ts";
import { commandRefusal, errorRefusal } from "./refusals.ts";
import { Sheet } from "./sheet.ts";
import { hasUnreadUse } from "./renames.ts";
import { strayOf } from "./strays.ts";
import { tidied } from "./tidy.ts";

export interface Prepared {
  readonly project: Project;
  readonly analysis: Analysis;
  readonly changes: readonly Change[];
  readonly packed: Packed | undefined;
}

function errorsOf({ diagnostics }: Analysis) {
  return diagnostics.filter(({ severity }) => severity === "error");
}

/** The last change in the text comes first, so its offsets hold after each earlier one. */
export function changesOf({ edits }: EditCandidate): readonly Change[] {
  return edits.map(({ start, end, text }) => ({ from: start, to: end, insert: text })).toReversed();
}

/** A text on its way to the one that the user wants. */
interface Step {
  readonly project: Project;
  readonly changes: readonly Change[];
}

/** These commands find their target in the map. The other ones need only the text. */
const NEED_MAP: ReadonlySet<EditCommand["kind"]> = new Set(["rename", "setInstanceProperty"]);

function run(project: Project, commands: readonly EditCommand[]) {
  const needsMap = commands.some(({ kind }) => NEED_MAP.has(kind));
  return prepare(project, commands, needsMap ? undefined : { mode: "sourceOnly" });
}

/** Reads the text again only if the library left blanks in it. */
function stepOf(project: Project, candidate: EditCandidate): Step | string {
  const text = project.documents[0]?.text ?? "";
  const made = changesOf(candidate);
  const changes = tidied(text, made);
  const isSame = changes.every(({ from, to, insert }, index) => {
    const before = made[index];
    return before?.from === from && before.to === to && before.insert === insert;
  });
  const next = isSame ? apply(project, candidate, "draft") : openSource(withChanges(text, changes));
  return next.ok ? { project: next.value, changes } : "Not valid here";
}

function deleted(project: Project, analysis: Analysis, edits: readonly MapEdit[]): Step | string {
  const targets = instancesFor(project, edits);
  if (typeof targets === "string") return targets;
  const deletion = deletionOf(project, analysis, [...targets.keys()]);
  if (typeof deletion === "string") return deletion;
  const prepared = run(project, deletion.commands);
  if (!prepared.ok) return commandRefusal(prepared.error, edits);
  const first = stepOf(project, prepared.value);
  if (typeof first === "string" || deletion.later.size === 0) return first;

  const places = [...deletion.later].flatMap(({ nameRange }) => {
    const name = nameRange && { from: nameRange.start, to: nameRange.end };
    return (name && moved(name, first.changes)?.from) ?? [];
  });
  const last = run(first.project, deletionAt(first.project, places));
  if (!last.ok) return commandRefusal(last.error, edits);
  const second = stepOf(first.project, last.value);
  if (typeof second === "string") return second;
  return { project: second.project, changes: [...first.changes, ...second.changes] };
}

function isDeletion(edit: MapEdit): edit is Extract<MapEdit, { kind: "delete" }> {
  return edit.kind === "delete";
}

function edited(project: Project, analysis: Analysis, edits: readonly MapEdit[]): Step | string {
  const others = edits.filter((edit) => !isDeletion(edit));
  if (others.length < edits.length) return deleted(project, analysis, edits);
  const commands = commandsOf(project, others, analysis);
  if (typeof commands === "string") return commands;
  const whole = run(project, commands);
  const isIncomplete = !whole.ok && whole.error.code === "incomplete-rename";
  const hasUse = (edit: MapEdit) =>
    edit.kind === "name" && hasUnreadUse(project, analysis, edit.at.name);
  if (isIncomplete && edits.some(hasUse)) return "Used elsewhere";
  // A word such as `reset` can be a name and also a property. The check of the map below covers it.
  const prepared = isIncomplete ? run(project, commands.map(partial)) : whole;
  if (!prepared.ok) return commandRefusal(prepared.error, edits);
  return stepOf(project, prepared.value);
}

function partial(command: EditCommand): EditCommand {
  return command.kind === "rename" ? { ...command, partial: true } : command;
}

/** Another part of the text can set the same value again, and that one wins. */
function hasEffect(edit: MapEdit, sheet: Sheet, changes: readonly Change[]) {
  if (edit.kind === "delete" || edit.kind === "addField" || edit.kind === "addRegister")
    return true;
  const own = moved(edit.at.own, changes);
  const name = edit.kind === "name" ? edit.name : edit.at.name;
  const found = own && sheet.useAt(own.from, { around: edit.at.around, name });
  if (!found) return false;
  const { node, field: index } = found;
  const field = index < 0 ? undefined : sheet.field(node, index);
  if (edit.kind === "name") {
    return sheet.nameOf(found) === edit.name;
  }
  if (edit.kind === "offset") return sheet.offset(node) === edit.offset;
  if (edit.kind === "bits") {
    const bits = field && sheet.numbered(node, field);
    return bits?.msb === edit.to.msb && bits.lsb === edit.to.lsb;
  }
  if (edit.kind === "reset") return field?.reset === edit.value;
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

/** Refuses the edits of the library that would break the text or not change the map as asked. */
export function change(
  project: Project,
  edits: readonly MapEdit[],
  previous?: Packed,
): Prepared | string {
  const [configuration] = project.configurations;
  const before = configuration && project.analyze(configuration.id);
  if (!configuration || !before?.ok) return "Not in source";
  const step = edited(project, before.value, edits);
  if (typeof step === "string") return step;
  const { changes } = step;
  const after = step.project.analyze(configuration.id);
  if (!after.ok) return "Not valid here";
  const analysis = after.value;
  const known = new Set(errorsOf(before.value).map(({ message }) => message));
  const added = errorsOf(analysis).find(({ message }) => !known.has(message));
  if (added) return errorRefusal(added, edits);
  if (analysis.status === "failed") {
    return { project: step.project, analysis, changes, packed: undefined };
  }
  const stray = before.value.status !== "failed" && strayOf(before.value.map, analysis.map, edits);
  if (stray) return `Also moves ${stray}`;
  const packed = packedOf(step.project, analysis, previous);
  const sheet = new Sheet(packed.columns);
  if (!edits.every((edit) => hasEffect(edit, sheet, changes))) return "Set elsewhere";
  return { project: step.project, analysis, changes, packed };
}

/** What the edits make of a part of the text that stands alone. It has no other declarations. */
export function preview(project: Project, edits: readonly MapEdit[]): readonly Change[] {
  const commands = commandsOf(
    project,
    edits.filter((edit) => !isDeletion(edit)),
  );
  if (typeof commands === "string") return [];
  const prepared = prepare(project, commands.map(partial));
  return prepared.ok ? tidied(project.documents[0]?.text ?? "", changesOf(prepared.value)) : [];
}
