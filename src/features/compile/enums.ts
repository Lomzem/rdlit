import {
  openSource,
  prepare,
  type Analysis,
  type AssignmentNode,
  type EditCommand,
  type EnumMemberNode,
  type EnumNode,
  type Project,
  type RegisterMap,
  type SyntaxNode,
} from "@lomzem/rdl";
import { withChanges, type Change } from "#features/documents";
import { hexOf } from "#lib/hex.ts";
import { lineBreakAt } from "#lib/line-break.ts";
import {
  commandsOf,
  isComponent,
  numberLike,
  pathTo,
  reasonWithout,
  STALE,
  targetIn,
  type EnumContent,
  type MapEdit,
} from "./edits.ts";
import { enumsIn, visibleIn } from "./enum-scope.ts";
import { known } from "./instances.ts";
import { commandRefusal } from "./refusals.ts";
import type { Span } from "./sheet.ts";

type Source = Project["documents"][number];

/** Whether a type or an enum has a name, anywhere in the text. */
function isTaken({ text, nodes }: Source, name: string) {
  return [...text.matchAll(new RegExp(`\\b${name}\\b`, "gu"))].some(({ index }) =>
    pathTo(nodes, { from: index, to: index + name.length }).some(
      (node) => (isComponent(node) || node.kind === "enum") && node.nameRange?.start === index,
    ),
  );
}

/** The enum that a part of the text names. */
function enumNodeIn({ text, nodes }: Source, place: Span, name: string) {
  const declared = visibleIn(enumsIn(text), place).get(name);
  const node = declared && pathTo(nodes, { from: declared.from, to: declared.to }).at(-1);
  return node?.kind === "enum" ? node : undefined;
}

type EnumEdit = Extract<MapEdit, { kind: "enum" }>;

interface Step {
  readonly project: Project;
  readonly changes: readonly Change[];
}

/** All changes are for the same text. The last one comes first, so its place holds after the others. */
function stepWith(project: Project, { text }: Source, all: readonly Change[]): Step | string {
  const changes = all.toSorted((one, other) => other.from - one.from || other.to - one.to);
  const opened = openSource(withChanges(text, changes), { previous: project });
  return opened.ok ? { project: opened.value, changes } : "Not valid here";
}

function changesFor(
  project: Project,
  commands: readonly EditCommand[],
  edit: EnumEdit,
): readonly Change[] | string {
  const isRename = commands.some(({ kind }) => kind === "rename");
  const prepared = prepare(project, commands, isRename ? undefined : { mode: "sourceOnly" });
  if (!prepared.ok) return commandRefusal(prepared.error, [edit]);
  return prepared.value.edits.map(({ start, end, text }) => ({
    from: start,
    to: end,
    insert: text,
  }));
}

/** The spaces before a statement, or nothing if something else stands before it in its line. */
function indentAt(text: string, start: number) {
  const before = text.slice(text.lastIndexOf("\n", start - 1) + 1, start);
  return before.trim() === "" ? before : undefined;
}

/** The start of a statement, or of the comments in the lines right above it. */
function startWithComments({ text, comments }: Source, start: number) {
  let first = start;
  for (;;) {
    const above = comments.findLast(({ range }) => range.end <= first);
    if (!above || indentAt(text, above.range.start) === undefined) return first;
    const gap = text.slice(above.range.end, first);
    if (gap.trim() !== "" || gap.split("\n").length > 2) return first;
    first = above.range.start;
  }
}

function memberText({ name, value }: EnumContent["members"][number]) {
  return `${name} = ${hexOf(value)};`;
}

/** The new enum stands before the register, so that the other fields of the register can have it. */
function definition(source: Source, place: number, { name, members }: EnumContent): Change {
  const path = pathTo(source.nodes, { from: place, to: place });
  const owner =
    path.find(
      (node) =>
        isComponent(node) && (node.componentKind === "reg" || node.componentKind === "field"),
    ) ?? path.at(-1);
  const { text } = source;
  const start = owner?.range.start ?? place;
  const indent = indentAt(text, start);
  const lines = members.map(memberText);
  if (indent === undefined) {
    return { from: start, to: start, insert: `enum ${name} { ${lines.join(" ")} }; ` };
  }
  const [first] = owner && isComponent(owner) ? owner.body : [];
  const own = first && indentAt(text, first.range.start);
  const inner = own !== undefined && own.length > indent.length ? own : `${indent}  `;
  const from = startWithComments(source, start);
  const lineBreak = lineBreakAt(text, from);
  const body = lines.map((line) => `${inner}${line}${lineBreak}`).join("");
  const insert = `enum ${name} {${lineBreak}${body}${indent}};${lineBreak}${indent}`;
  return { from, to: from, insert };
}

function inserted(
  project: Project,
  source: Source,
  analysis: Analysis,
  edit: EnumEdit,
): readonly Change[] | string {
  const { at, to } = edit;
  const value = { word: to.name };
  const commands = commandsOf(
    project,
    [{ kind: "property", at, property: "encode", value }],
    analysis,
  );
  if (typeof commands === "string") return commands;
  const changes = changesFor(project, commands, edit);
  const [first] = changes;
  if (typeof changes === "string" || typeof first !== "object") return changes;
  return [...changes, definition(source, first.from, to)];
}

/** The end of a member with the comment behind it. */
function lineEnd(text: string, end: number) {
  const [rest = ""] =
    /^[ \t]*(?:\/\/[^\r\n]*|\/\*[^\r\n]*?\*\/[ \t]*(?=[\r\n]))?/u.exec(text.slice(end)) ?? [];
  return end + (rest.trim() === "" ? 0 : rest.length);
}

/** The new members stand behind the last one, in its form. */
function added(text: string, last: EnumMemberNode, members: EnumContent["members"]): Change {
  const indent = indentAt(text, last.range.start);
  const lines = members.map(memberText);
  const place = indent === undefined ? last.range.end : lineEnd(text, last.range.end);
  const before = indent === undefined ? " " : lineBreakAt(text, last.range.end) + indent;
  return { from: place, to: place, insert: lines.map((line) => before + line).join("") };
}

function commandsForMember(
  node: EnumMemberNode,
  now: EnumContent["members"][number] | undefined,
  before: bigint | undefined,
): readonly EditCommand[] {
  if (!now) return [{ kind: "delete", target: node }];
  const { value } = node;
  return [
    ...(now.name === node.name
      ? []
      : [{ kind: "rename", target: node, name: now.name } satisfies EditCommand]),
    ...(value && now.value !== before
      ? [
          {
            kind: "replaceExpression",
            target: node,
            expression: numberLike(value.text, now.value),
          } satisfies EditCommand,
        ]
      : []),
  ];
}

/** A member without a value in the text counts on from the one before it. */
function writtenValues(node: EnumNode, now: ReadonlyMap<string, bigint>): readonly Change[] {
  const changes: Change[] = [];
  let next = 0n;
  for (const { name, nameRange, value } of node.members) {
    const wanted = now.get(name);
    if (wanted === undefined) continue;
    const place = nameRange?.end;
    if (!value && wanted !== next && place !== undefined) {
      changes.push({ from: place, to: place, insert: ` = ${hexOf(wanted)}` });
    }
    next = wanted + 1n;
  }
  return changes;
}

function changed(
  project: Project,
  source: Source,
  analysis: Analysis,
  edit: EnumEdit,
): readonly Change[] | string {
  const { at, from, to } = edit;
  const target = targetIn(project, at, analysis);
  const encode = target?.shown && known(target.shown, "encode");
  if (!target) return reasonWithout(project, at);
  if (!from || encode?.kind !== "enumType" || encode.name !== from.name) return STALE;
  const values = new Map(encode.members.map(({ name, value }) => [name, value]));
  const isSame =
    values.size === from.members.length &&
    from.members.every(({ name, value }) => values.get(name) === value);
  const place = placeOfEncode(target);
  const node = place && enumNodeIn(source, place, from.name);
  const last = node?.members.at(-1);
  if (!isSame || !node || !last) return STALE;

  const kept = new Map(
    to.members.flatMap((one) => (one.was === undefined ? [] : [[one.was, one]])),
  );
  const news = to.members.filter(({ was }) => was === undefined);
  const commands: readonly EditCommand[] = [
    ...(to.name === from.name
      ? []
      : [{ kind: "rename", target: node, name: to.name } satisfies EditCommand]),
    ...node.members.flatMap((one) =>
      commandsForMember(one, kept.get(one.name), values.get(one.name)),
    ),
  ];
  const changes = commands.length > 0 ? changesFor(project, commands, edit) : [];
  if (typeof changes === "string") return changes;
  return [
    ...changes,
    ...writtenValues(node, new Map([...kept].map(([name, { value }]) => [name, value]))),
    ...(news.length > 0 ? [added(source.text, last, news)] : []),
  ];
}

/**
 * A field that does not have the enum, but whose reset names one of its values. The page tells only
 * of the fields that have it.
 */
export function strayReset(before: RegisterMap, after: RegisterMap, { from }: EnumEdit) {
  if (!from) return undefined;
  const now = [...after.walk()];
  for (const [at, one] of [...before.walk()].entries()) {
    const other = now[at];
    if (one.kind !== "field" || other?.kind !== "field" || one.reset === other.reset) continue;
    const encode = known(one, "encode");
    if (encode?.kind !== "enumType" || encode.name !== from.name) return one.name;
  }
  return undefined;
}

/** Where the text gives the field its enum: in its type, or in an assignment from outside. */
function placeOfEncode({
  component,
  override,
}: {
  readonly component: SyntaxNode | undefined;
  readonly override: AssignmentNode | undefined;
}): Span | undefined {
  if (override) return { from: override.range.start, to: override.range.start };
  return component && { from: component.range.start, to: component.range.end };
}

/** Gives a field a new enum, or changes the one that it has. The definition and its uses are one step. */
export function enumStep(project: Project, analysis: Analysis, edit: EnumEdit): Step | string {
  const [source] = project.documents;
  if (!source) return STALE;
  const { from, to } = edit;
  // The same name in another scope would hide it from some fields, or hide the other one.
  if (to.name !== from?.name && isTaken(source, to.name)) return "Name in use";
  const changes = from
    ? changed(project, source, analysis, edit)
    : inserted(project, source, analysis, edit);
  return typeof changes === "string" ? changes : stepWith(project, source, changes);
}
