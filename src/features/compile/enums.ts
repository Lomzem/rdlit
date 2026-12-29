import {
  openSource,
  prepare,
  type Analysis,
  type EditCommand,
  type EnumMemberNode,
  type EnumDeclaration,
  type EnumNode,
  type FieldInstance,
  type Project,
  type ExpressionNode,
  type SyntaxNode,
} from "@lomzem/rdl";
import { withChanges, type Change } from "#features/documents";
import { lineBreakAt } from "#lib/line-break.ts";
import {
  commandsOf,
  isComponent,
  numberLike,
  sizedHex,
  pathTo,
  STALE,
  NOT_WRITTEN,
  type Declared,
  type EnumContent,
  type MapEdit,
} from "./edits.ts";
import { enumOf, type Names } from "./enum-facts.ts";
import { declarationOf, known } from "./instances.ts";
import { commandRefusal } from "./refusals.ts";

type Source = Project["documents"][number];

/** Whether a type or an enum has a name, anywhere in the text. */
function isTaken({ text, nodes }: Source, { enums }: Analysis, name: string) {
  if (enums.some((one) => one.name === name)) return true;
  return [...text.matchAll(new RegExp(`\\b${name}\\b`, "gu"))].some(({ index }) =>
    pathTo(nodes, { from: index, to: index + name.length }).some(
      (node) => isComponent(node) && node.nameRange?.start === index,
    ),
  );
}

function nodeOf({ nodes }: Source, declared: EnumDeclaration | undefined) {
  if (!declared) return undefined;
  const { start } = declared.nameRange;
  return pathTo(nodes, { from: start, to: start }).findLast((node) => node.kind === "enum");
}

/** The name that the user knows a part of the text by. */
function nameAround({ nodes }: Source, at: number) {
  for (const node of pathTo(nodes, { from: at, to: at }).toReversed()) {
    if (node.kind === "assignment" && node.target !== undefined) return node.target;
    if (node.kind === "instance" || node.kind === "enum") return node.name;
    const name = isComponent(node) && (node.name ?? node.instances[0]?.name);
    if (name) return name;
  }
  return undefined;
}

/**
 * What names one of these values, also in a type without a use. Other tools refuse the whole text
 * then.
 */
function userOf(
  source: Source,
  { references }: Names,
  { name, members }: Pick<EnumNode, "name" | "members">,
) {
  const starts = new Set(members.map(({ nameRange }) => nameRange?.start));
  const places = references
    .filter((one) => starts.has(one.definition.start))
    .map(({ range }) => range.start);
  const first = places.reduce((one, other) => Math.min(one, other), Infinity);
  return first === Infinity ? undefined : (nameAround(source, first) ?? name);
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

/** The end of the licence that a file starts with: one block, or a run of line comments. */
function licenceEnd(text: string) {
  const [header = ""] = /^\s*(?:\/\*[^]*?\*\/|\/\/[^\n]*(?:\n[ \t]*\/\/[^\n]*)*)/u.exec(text) ?? [];
  return /copyright|licen[cs]e|SPDX/iu.test(header) ? header.length : 0;
}

/** The start of a statement, or of the comments in the lines right above it. */
function startWithComments({ text, comments }: Source, start: number) {
  const top = licenceEnd(text);
  let first = start;
  for (;;) {
    const above = comments.findLast(({ range }) => range.end <= first);
    if (!above || above.range.start < top) return first;
    if (indentAt(text, above.range.start) === undefined) return first;
    const gap = text.slice(above.range.end, first);
    if (gap.trim() !== "" || gap.split("\n").length > 2) return first;
    first = above.range.start;
  }
}

function memberText({ name, value }: EnumContent["members"][number]) {
  return `${name} = ${sizedHex(value)};`;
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
      changes.push({ from: place, to: place, insert: ` = ${sizedHex(wanted)}` });
    }
    next = wanted + 1n;
  }
  return changes;
}

/** The field in the compiled map, also if a macro wrote parts of its declaration. */
function fieldAt(analysis: Analysis, at: Declared): FieldInstance | undefined {
  if (analysis.status === "failed") return undefined;
  const { map } = analysis;
  const drop = map.roots[0]?.kind === "addrmap" ? 1 : 0;
  for (const instance of map.walk()) {
    if (instance.kind !== "field" || instance.name !== at.name) continue;
    const { own } = declarationOf(map, instance);
    if (own[0] !== at.own.from || own[1] !== at.own.to) continue;
    if (instance.path.split(".").slice(drop, -1).join(".") === at.around) return instance;
  }
  return undefined;
}

function unwrapped(ast: ExpressionNode | undefined) {
  while (ast?.kind === "parenthesized") ast = ast.expression;
  return ast;
}

function isLongReset(node: SyntaxNode | undefined) {
  if (node?.kind !== "assignment" && node?.kind !== "instance") return false;
  if (node.kind === "assignment" && node.property !== "reset") return false;
  const ast = unwrapped((node.kind === "assignment" ? node.expression : node.reset)?.ast);
  if (ast?.kind !== "cast" || ast.target.kind !== "identifier" || ast.target.escaped) return false;
  if (ast.target.name !== "longint" && ast.target.name !== "longint unsigned") return false;
  const operand = unwrapped(ast.operand);
  return operand?.kind === "select" && operand.operator === "::";
}

function changed(
  project: Project,
  source: Source,
  analysis: Analysis,
  edit: EnumEdit,
): readonly Change[] | string {
  const { at, from, to } = edit;
  const shown = fieldAt(analysis, at);
  const encode = shown && known(shown, "encode");
  if (!from || !shown || encode?.kind !== "enumType") return STALE;
  if (analysis.status === "failed" || encode.name !== from.name) return STALE;
  const values = new Map(encode.members.map(({ name, value }) => [name, value]));
  const isSame =
    values.size === from.members.length &&
    from.members.every(({ name, value }) => values.get(name) === value);
  if (!isSame) return STALE;
  const node = nodeOf(source, enumOf(analysis.map, analysis, shown));
  const last = node?.members.at(-1);
  // A macro can write the enum, or some of its values.
  if (!last || node?.members.length !== values.size) return NOT_WRITTEN;

  const kept = new Map(
    to.members.flatMap((one) => (one.was === undefined ? [] : [[one.was, one]])),
  );
  // An imported longint cast can silently truncate a member even on a wider field.
  const widened = new Set(
    node.members.flatMap(({ name, nameRange }) => {
      const next = kept.get(name)?.value;
      return next !== undefined && next !== values.get(name) && next >> 64n
        ? [nameRange?.start]
        : [];
    }),
  );
  if (
    widened.size &&
    analysis.references.some(({ definition: declared, range }) => {
      if (!widened.has(declared.start)) return false;
      const place = pathTo(source.nodes, { from: range.start, to: range.end }).at(-1);
      return isLongReset(place);
    })
  )
    return "Reset too wide";
  const gone = node.members.filter(({ name }) => !kept.has(name));
  const user =
    gone.length > 0 ? userOf(source, analysis, { name: node.name, members: gone }) : undefined;
  if (user !== undefined) return `Used by ${user}`;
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

/** Gives a field a new enum, or changes the one that it has. The definition and its uses are one step. */
export function enumStep(project: Project, analysis: Analysis, edit: EnumEdit): Step | string {
  const [source] = project.documents;
  if (!source) return STALE;
  const { from, to } = edit;
  // The same name in another scope would hide it from some fields, or hide the other one.
  if (to.name !== from?.name && isTaken(source, analysis, to.name)) return "Name in use";
  const changes = from
    ? changed(project, source, analysis, edit)
    : inserted(project, source, analysis, edit);
  return typeof changes === "string" ? changes : stepWith(project, source, changes);
}
