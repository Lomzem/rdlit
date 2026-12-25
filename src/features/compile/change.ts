import { apply, prepare, type Analysis, type EditCandidate, type Project } from "@lomzem/rdl";
import type { Change } from "#features/documents";
import type { Columns } from "./columns.ts";
import { differencesOf } from "./differences.ts";
import { moved } from "./drift.ts";
import { commandsOf, type MapEdit } from "./edits.ts";
import { hintsOf } from "./hints.ts";
import { pack } from "./pack.ts";
import { Sheet } from "./sheet.ts";
import { hasUnreadUse } from "./renames.ts";
import { strayOf } from "./strays.ts";

export interface Prepared {
  readonly project: Project;
  readonly analysis: Analysis;
  readonly changes: readonly Change[];
  readonly columns: Columns | undefined;
}

function errorsOf({ diagnostics }: Analysis) {
  return diagnostics.flatMap(({ severity, message }) => (severity === "error" ? [message] : []));
}

/** The last change in the text comes first, so its offsets hold after each earlier one. */
export function changesOf({ edits }: EditCandidate): readonly Change[] {
  return edits.map(({ start, end, text }) => ({ from: start, to: end, insert: text })).toReversed();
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
    return edit.path.length === 0 || sheet.folder(node) === edit.path.join(" / ");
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
  return shown === ("text" in value ? value.text : value.word);
}

/** Refuses the edits of the library that would break the text or not change the map as asked. */
export function change(project: Project, edits: readonly MapEdit[]): Prepared | string {
  const [configuration] = project.configurations;
  const before = configuration && project.analyze(configuration.id);
  if (!configuration || !before?.ok) return "Not in source";
  const commands = commandsOf(project, edits, before.value);
  if (typeof commands === "string") return commands;
  const whole = prepare(project, commands);
  const isIncomplete = !whole.ok && whole.error.code === "incomplete-rename";
  const hasUse = (edit: MapEdit) =>
    edit.kind === "name" && hasUnreadUse(project, before.value, edit.at.name);
  if (isIncomplete && edits.some(hasUse)) return "Used elsewhere";
  // A word such as `reset` can be a name and also a property. The check of the map below covers it.
  const prepared = isIncomplete
    ? prepare(
        project,
        commands.map((command) =>
          command.kind === "rename" ? { ...command, partial: true } : command,
        ),
      )
    : whole;
  if (!prepared.ok) {
    return prepared.error.code === "invalid-command" ? "Reserved word" : prepared.error.message;
  }
  const analysis = prepared.value.analyses[configuration.id];
  const applied = apply(project, prepared.value, "draft");
  if (!analysis || !applied.ok) return "Not in source";
  const known = errorsOf(before.value);
  const added = errorsOf(analysis).find((message) => !known.includes(message));
  if (added !== undefined) return added;
  const changes = changesOf(prepared.value);
  if (analysis.status === "failed") {
    return { project: applied.value, analysis, changes, columns: undefined };
  }
  const stray = before.value.status !== "failed" && strayOf(before.value.map, analysis.map, edits);
  if (stray) return `Also moves ${stray}`;
  const columns = pack(
    analysis.map,
    differencesOf(analysis.diagnostics),
    hintsOf(analysis.diagnostics),
  );
  const sheet = new Sheet(columns);
  if (!edits.every((edit) => hasEffect(edit, sheet, changes))) return "Set elsewhere";
  return { project: applied.value, analysis, changes, columns };
}

/** What the edits make of a part of the text that stands alone. It has no other declarations. */
export function preview(project: Project, edits: readonly MapEdit[]): readonly Change[] {
  const commands = commandsOf(project, edits);
  if (typeof commands === "string") return [];
  const prepared = prepare(
    project,
    commands.map((command) =>
      command.kind === "rename" ? { ...command, partial: true } : command,
    ),
  );
  return prepared.ok ? changesOf(prepared.value) : [];
}
