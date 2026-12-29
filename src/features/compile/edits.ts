import {
  literal,
  type Analysis,
  type RegisterMap,
  type AssignmentNode,
  type ComponentNode,
  type ComponentSpec,
  type EditCommand,
  type Instance,
  type InstanceNode,
  type Project,
  type SyntaxNode,
} from "@lomzem/rdl";
import { identifier } from "#lib/rdl-name.ts";
import { hexOf } from "#lib/hex.ts";
import { lineBreakAt } from "#lib/line-break.ts";
import { EFFECT_PROPERTIES, softwareOf } from "./access.ts";
import type { Told } from "./layout.ts";
import type { Bits, Span } from "./sheet.ts";
import { withoutComments } from "./strings.ts";

/** Where the text declares a register or a field that the map shows. */
export interface Declared {
  readonly own: Span;
  /** The same place as `own`, or the named type. */
  readonly type: Span;
  /** The register or container with it. A field of a named type stays when that goes away. */
  readonly user: Span;
  readonly name: string;
  /** The path of what is around it. Two uses of a type have the same text, but not the same path. */
  readonly around: string;
}

export type PropertyValue =
  | bigint
  | true
  | { readonly text: string }
  /** A word of the language, for example `rclr`. */
  | { readonly word: string };

/** An edit that can move other things. */
interface Moving {
  /** What else moves, as the page told the user. The Worker refuses an edit that does it otherwise. */
  readonly also?: readonly Told[];
}

/** An edit that gives a register an address. The offset in the text counts from its container. */
interface Placing extends Moving {
  /**
   * The address that the page told, in the first elements of the arrays around it. Another edit can
   * move the container meanwhile, and then the Worker refuses this one.
   */
  readonly address?: bigint;
}

/** The name and the values of an enum. */
export interface EnumContent {
  readonly name: string;
  readonly members: readonly {
    readonly name: string;
    readonly value: bigint;
    /** The name that it has in the text until now. A new one has none. */
    readonly was?: string;
  }[];
}

export interface ResetMember {
  readonly type: string;
  readonly name: string;
  readonly value: bigint;
  /** Range of the enum name in the source. Equal spellings can refer to different declarations. */
  readonly definition: Span;
}

export type ResetValue = bigint | ResetMember | undefined;

export function resetName({ type, name }: Pick<ResetMember, "type" | "name">) {
  return `${type}::${name}`;
}

/** One change, in the terms of the map. The numbers in `at` are places in the current text. */
export type MapEdit =
  | { readonly kind: "name"; readonly at: Declared; readonly name: string }
  /** The address of a register inside its container. Without one, it follows the one before it. */
  | (Placing & {
      readonly kind: "offset";
      readonly at: Declared;
      readonly offset: bigint | undefined;
      /** The offset that the page told if the text gives none. */
      readonly follows?: bigint;
    })
  | (Moving & {
      readonly kind: "bits";
      readonly at: Declared;
      /** Both have the numbers of the text, so `msb` is the smaller one with `msb0`. */
      readonly from: Bits;
      readonly to: Bits;
    })
  | { readonly kind: "reset"; readonly at: Declared; readonly value: ResetValue }
  | {
      readonly kind: "software";
      readonly at: Declared;
      readonly from: string;
      readonly to: string;
    }
  | {
      readonly kind: "property";
      readonly at: Declared;
      readonly property: string;
      readonly value: PropertyValue | undefined;
    }
  /** Gives a field a new enum. With `from`, it changes that one, also for the other fields with it. */
  | {
      readonly kind: "enum";
      readonly at: Declared;
      readonly from?: EnumContent;
      readonly to: EnumContent;
      /** What the page tells: the fields that have the enum then, and those with another reset. */
      readonly told: { readonly uses: readonly string[]; readonly resets: readonly string[] };
    }
  | { readonly kind: "folder"; readonly at: Declared; readonly path: readonly string[] }
  | (Moving & {
      readonly kind: "delete";
      readonly at: Declared;
      /** How many assignments the page told that go with all of the edits, if it told of any. */
      readonly assignments?: number;
    })
  | {
      readonly kind: "addField";
      readonly at: Declared;
      readonly name: string;
      readonly bit: number;
    }
  | (Placing & {
      readonly kind: "addRegister";
      /** The register before the new one, which gives it its folder. A file without any has none. */
      readonly at: Declared | undefined;
      readonly name: string;
      readonly offset: bigint;
      /** Its bits, if they are others than those of all new registers there. */
      readonly width?: number;
    })
  /** Sets properties of this instance alone, and not of its type. */
  | {
      readonly kind: "assign";
      readonly at: Declared;
      readonly values: Readonly<Record<string, string>>;
    }
  /** Brings back a field in this register, or a register beside this one. */
  | { readonly kind: "restore"; readonly at: Declared; readonly component: ComponentSpec };

/** Takes back one difference to an older text. The Worker knows what that needs. */
export interface Revert {
  readonly kind: "revert";
  readonly at: Declared;
  /** The numbers of the two maps that differ. */
  readonly map: number;
  readonly base: number;
  readonly row: number;
  readonly difference: number;
  /** Whether only this instance gets the value back, and not the others with the same type. */
  readonly isAlone: boolean;
  /** The nodes of the current map that change, as the page told the user. */
  readonly nodes: readonly number[];
  /** The fields that change in them. */
  readonly fields: readonly NamedField[];
}

/** A field of a node. One that comes back is not in the map yet, so it has only its name. */
export interface NamedField {
  readonly node: number;
  readonly name: string;
}

/** The commands for an edit, or a short reason against it. */
type Translated = readonly EditCommand[] | string;

export const STALE = "Source changed";
export const NOT_WRITTEN = "Not in source";
export const FOLDER = "doc_group";

function isAt(node: SyntaxNode, { from, to }: Span) {
  return node.range.start === from && node.range.end === to;
}

/** The last node that starts at a place or before it. */
function lastUpTo(nodes: readonly SyntaxNode[], place: number) {
  let [low, high] = [0, nodes.length];
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((nodes[middle]?.range.start ?? 0) <= place) low = middle + 1;
    else high = middle;
  }
  return nodes[low - 1];
}

/** The nodes that contain a place, from the outer one to the inner one. */
export function pathTo(nodes: readonly SyntaxNode[], span: Span): readonly SyntaxNode[] {
  const around = lastUpTo(nodes, span.from);
  if (!around || around.range.end < span.to) return [];
  return [around, ...(isAt(around, span) ? [] : pathTo(around.children, span))];
}

export function isComponent(node: SyntaxNode | undefined): node is ComponentNode {
  return node?.kind === "component";
}

interface Found {
  readonly instance: InstanceNode;
  readonly component: ComponentNode | undefined;
}

/** The text can be newer than the map, so the declaration may have changed its form. */
export function findIn(
  nodes: readonly SyntaxNode[],
  { own, type, name }: Pick<Declared, "own" | "type" | "name">,
): Found | undefined {
  const component = pathTo(nodes, type).findLast(
    (node): node is ComponentNode => isComponent(node) && isAt(node, type),
  );
  if (component && own.from === type.from) {
    const [only, ...others] = component.instances;
    const instance =
      others.length === 0 ? only : component.instances.find((one) => one.name === name);
    return instance && { instance, component };
  }
  const instance = pathTo(nodes, own).at(-1);
  return instance?.kind === "instance" && isAt(instance, own) ? { instance, component } : undefined;
}

/** An unsized RDL literal holds at most 64 bits. Size larger ones to the written hex digits. */
export function sizedHex(value: bigint) {
  const hex = hexOf(value);
  return value >> 64n ? `${(hex.length - 2) * 4}'h${hex.slice(2)}` : hex;
}

/** A number in the notation of the one that it replaces, with the same groups of digits. */
export function numberLike(before: string, value: bigint) {
  const size = before.split("_").at(-1)?.length ?? 0;
  const grouped = (digits: string) =>
    before.includes("_")
      ? digits.replaceAll(/\w(?=\w)/gu, (digit, at: number) =>
          (digits.length - at - 1) % size === 0 ? `${digit}_` : digit,
        )
      : digits;
  if (!(value >> 64n) && /^[\d_]+$/u.test(before)) return grouped(value.toString());
  const [, prefix = "", digits = ""] = /^(0x|\d+'h)([\da-f_]+)$/iu.exec(before) ?? [];
  const width = /^\d+/u.exec(prefix)?.[0];
  const isTooWide = width !== undefined && prefix !== "0x" && value >> BigInt(width) > 0n;
  if (!prefix || isTooWide || (prefix === "0x" && value >> 64n)) return sizedHex(value);
  const written = value.toString(16);
  const cased = /[a-f]/u.test(digits) ? written : written.toUpperCase();
  const least = digits.startsWith("0") ? digits.replaceAll("_", "").length : 0;
  return prefix + grouped(cased.padStart(least, "0"));
}

function expressionOf(value: PropertyValue, before = "") {
  if (value === true) return undefined;
  if (typeof value === "bigint") return numberLike(before, value);
  return "text" in value ? literal(value.text) : value.word;
}

function ownOf({ body }: ComponentNode, name: string) {
  return body.find(
    (node): node is AssignmentNode =>
      node.kind === "assignment" && !node.default && node.property === name,
  );
}

function property(target: ComponentNode, name: string, value: PropertyValue | undefined) {
  if (value === undefined) return { kind: "removeProperty", target, property: name } as const;
  const expression = expressionOf(value, ownOf(target, name)?.expression?.text);
  return { kind: "setProperty", target, property: name, expression } as const;
}

/** Keeps the part of the range that stays, because it can be an expression. */
function bitCommands(target: InstanceNode, from: Bits, to: Bits): readonly EditCommand[] {
  const { bitRange, bitWidth } = target;
  const [msb, lsb] = [String(to.msb), String(to.lsb)];
  if (bitRange) {
    return (["msb", "lsb"] as const).flatMap((slot) =>
      from[slot] === to[slot]
        ? []
        : [{ kind: "replaceExpression", target, slot, expression: String(to[slot]) } as const],
    );
  }
  // The language counts such a field from the bit with the smallest number.
  const isSameStart = Math.min(from.msb, from.lsb) === Math.min(to.msb, to.lsb);
  if (!bitWidth || !isSameStart) return [{ kind: "setBitRange", target, msb, lsb }];
  const width = String(Math.abs(to.msb - to.lsb) + 1);
  return [{ kind: "replaceExpression", target, slot: { dimension: 0 }, expression: width }];
}

/** One declaration that an edit changes, with the instance of it that the user sees. */
interface Target extends Found {
  readonly nodes: readonly SyntaxNode[];
  /** Missing in a preview, which has no other declarations. */
  readonly shown: Instance | undefined;
  readonly map: RegisterMap | undefined;
  /** All instances that the declaration makes. */
  readonly same: readonly Instance[];
}

function propertyCommands(
  target: Target,
  name: string,
  value: PropertyValue | undefined,
): Translated {
  const { component } = target;
  const override = overrideOf(target, name);
  if (!override) return component ? [property(component, name, value)] : NOT_WRITTEN;
  if (value === undefined) return [{ kind: "delete", target: override }];
  const expression = expressionOf(value, override.expression?.text) ?? "true";
  return [{ kind: "replaceExpression", target: override, expression }];
}

function resetCommands(target: Target, value: ResetValue): Translated {
  if (target.map && typeof value === "object") {
    const { shown, map } = target;
    if (shown?.kind !== "field") return STALE;
    const visible = map
      .enumsFor(shown, "reset")
      ?.find(
        (one) =>
          one.name === value.type &&
          one.nameRange.start === value.definition.from &&
          one.nameRange.end === value.definition.to,
      );
    const member = visible?.definition.members.find((one) => one.name === value.name);
    if (!member || member.value !== value.value || value.value < 0n) return STALE;
  }
  const next =
    typeof value === "object"
      ? { word: `bit'(${identifier(value.type)}::${identifier(value.name)})` }
      : value;
  const { reset } = target.instance;
  if (!reset || overrideOf(target, "reset")) {
    return propertyCommands(target, "reset", next);
  }
  const place = { target: target.instance, slot: "reset" } as const;
  if (next === undefined) return [{ kind: "removeExpression", ...place }];
  return [
    {
      kind: "replaceExpression",
      ...place,
      expression: typeof next === "object" ? next.word : numberLike(reset.text, next),
    },
  ];
}

type Effect = keyof typeof EFFECT_PROPERTIES;

/**
 * An effect belongs to the access, so it goes where the text sets the access. If that is outside the
 * type, the other uses of the type keep their access.
 */
function outsideEffect(
  target: Target,
  assignments: readonly AssignmentNode[],
  name: Effect,
  expression: string,
): readonly EditCommand[] {
  const effects = assignments.filter(({ property: own }) => own !== "sw");
  const there = effects.find(({ property: own }) => own === name);
  const deletions = effects
    .filter((one) => one !== there)
    .map((one) => ({ kind: "delete", target: one }) as const);
  if (there) return [...deletions, { kind: "replaceExpression", target: there, expression }];
  // An assignment inside a type is for each use of that type.
  const uses = target.same.filter((shown) =>
    assignments.some((one) => overrideOf({ ...target, shown }, one.property) === one),
  );
  return [
    ...deletions,
    ...uses.map(
      (use) => ({ kind: "setInstanceProperty", target: use, property: name, expression }) as const,
    ),
  ];
}

function effectCommands(target: Target, name: Effect, word: string | undefined): Translated {
  const { component } = target;
  const properties = EFFECT_PROPERTIES[name];
  const outside = ["sw", ...properties].flatMap((own) => overrideOf(target, own) ?? []);
  if (word !== undefined && outside.length > 0) return outsideEffect(target, outside, name, word);
  const old = properties.filter(
    (own) =>
      (word === undefined || own !== name) &&
      (outside.some((one) => one.property === own) || (component && ownOf(component, own))),
  );
  return joined([
    ...old.map((own) => propertyCommands(target, own, undefined)),
    word === undefined ? [] : propertyCommands(target, name, { word }),
  ]);
}

function softwareCommands(target: Target, from: string, to: string): Translated {
  const [before, after] = [softwareOf(from), softwareOf(to)];
  const effects = (["onwrite", "onread"] as const).filter((name) => before[name] !== after[name]);
  return joined([
    before.sw === after.sw ? [] : propertyCommands(target, "sw", { word: after.sw }),
    ...effects.map((name) => effectCommands(target, name, after[name])),
  ]);
}

/** All commands, or the first reason against them. */
function joined(parts: readonly Translated[]): Translated {
  const refusal = parts.find((part) => typeof part === "string");
  return refusal ?? parts.flatMap((part) => (typeof part === "string" ? [] : part));
}

/** The property that names a folder belongs to the tools, not to the language. */
function folderDeclaration(
  nodes: readonly SyntaxNode[],
  documentId: string,
): readonly EditCommand[] {
  if (nodes.some((node) => node.kind === "property" && node.name === FOLDER)) return [];
  const declared = {
    name: FOLDER,
    type: "string[]",
    components: ["reg"],
    origin: "rdlit",
  } as const;
  return [{ kind: "declareProperty", documentId, property: declared }];
}

function folderOf(register: Instance | undefined) {
  const folder = register?.properties[FOLDER];
  if (folder?.state !== "known" || folder.value.kind !== "array") return [];
  return folder.value.elements.flatMap((part) => (part.kind === "string" ? [part.value] : []));
}

/**
 * One use of a named type gets its folder at that use, so the other uses keep theirs. An assignment
 * from outside wins over all others.
 */
function folderCommands(target: Target, path: readonly string[]): Translated {
  const { component, shown } = target;
  const isInline = component?.anonymous === true && component.instances.length === 1;
  const override = overrideOf(target, FOLDER);
  if (path.length === 0) {
    const own = isInline && ownOf(component, FOLDER);
    return [
      ...(override ? [{ kind: "delete", target: override } as const] : []),
      ...(own ? [property(component, FOLDER, undefined)] : []),
    ];
  }
  const expression = literal(path);
  if (override) return [{ kind: "replaceExpression", target: override, expression }];
  if (isInline) return [{ kind: "setProperty", target: component, property: FOLDER, expression }];
  if (!shown) return STALE;
  return [{ kind: "setInstanceProperty", target: shown, property: FOLDER, expression }];
}

/** The instances that some parts of the text make, by the start of the part. */
function instancesAt(map: RegisterMap | undefined, starts: ReadonlySet<number>) {
  const found = new Map<number, Instance[]>();
  if (!map || starts.size === 0) return found;
  for (const instance of map.walk()) {
    const start = map.source(instance)?.range.start ?? -1;
    if (!starts.has(start)) continue;
    const same = found.get(start);
    if (same) same.push(instance);
    else found.set(start, [instance]);
  }
  return found;
}

/** The library starts a path with the file's own map, which has no row. */
function aroundOf({ path }: Instance) {
  return path.split(".").slice(1, -1).join(".");
}

function instanceOf(instances: readonly Instance[], at: Declared | undefined) {
  const inside = instances.filter((instance) => aroundOf(instance) === at?.around);
  // A macro can make several instances at one place.
  return inside.find(({ name }) => name === at?.name) ?? inside[0];
}

/** An assignment from outside the type wins over it, so the edit changes that one. */
function overrideOf({ nodes, shown, map }: Target, name: string): AssignmentNode | undefined {
  const value = shown?.properties[name];
  if (!shown || value?.state !== "known" || value.origin !== "dynamic") return undefined;
  const source = map?.propertySource(shown, name);
  if (!source) return undefined;
  const { start, end } = source.range;
  const node = pathTo(nodes, { from: start, to: end }).at(-1);
  return node?.kind === "assignment" ? node : undefined;
}

function insertRegister(
  { nodes, id, text }: Project["documents"][number],
  { at, name, offset, width }: Extract<MapEdit, { kind: "addRegister" }>,
  neighbour: Instance | undefined,
): Translated {
  const path = folderOf(neighbour);
  const register: ComponentSpec = {
    kind: "reg",
    instance: name,
    address: hexOf(offset),
    properties: {
      ...(width !== undefined && { regwidth: `${width}` }),
      ...(path.length > 0 && { [FOLDER]: literal(path) }),
    },
    children: [
      {
        kind: "field",
        instance: "FIELD_0",
        range: { msb: "0", lsb: "0" },
        properties: { sw: "rw", hw: "r", reset: "0x0" },
      },
    ],
  };
  const declarations = path.length > 0 ? folderDeclaration(nodes, id) : [];
  if (!at) {
    const parent = nodes.findLast(
      (node): node is ComponentNode => isComponent(node) && node.componentKind === "addrmap",
    );
    if (parent) {
      return [
        ...declarations,
        { kind: "insertComponent", documentId: id, parent, component: register },
      ];
    }
    const component: ComponentSpec = { kind: "addrmap", name: "top", children: [register] };
    return [...declarations, { kind: "insertComponent", documentId: id, component }];
  }
  const { parent, after } = statementAt(nodes, at);
  if (!after) return STALE;
  const last = lastBehind(text, parent?.body ?? nodes, after);
  return [
    ...declarations,
    { kind: "insertComponent", documentId: id, parent, after: last, component: register },
  ];
}

/** The statement in the body around it that makes a register or a container. */
function statementAt(nodes: readonly SyntaxNode[], at: Declared) {
  const parent = pathTo(nodes, at.own).findLast(
    (node): node is ComponentNode => isComponent(node) && !isAt(node, at.own),
  );
  return { parent, after: pathTo(parent?.body ?? [], at.own)[0] };
}

/** Whether a statement places something, and if the text gives the first address in it. */
function placedIn(node: SyntaxNode) {
  const [first] = isComponent(node) ? node.instances : [node];
  if (first?.kind !== "instance") return undefined;
  const isBits = first.componentKind === "signal" || first.componentKind === "field";
  return isBits ? undefined : { hasAddress: first.address !== undefined };
}

/**
 * The last of the nodes that follow one without an address of their own. A new register with an
 * address stands behind them, or they would follow it instead. The instances of one list stay
 * together.
 */
function lastBehind(text: string, nodes: readonly SyntaxNode[], first: SyntaxNode) {
  let last = first;
  for (const node of nodes.slice(nodes.indexOf(first) + 1)) {
    const placed = placedIn(node);
    if (!placed) continue;
    const between = withoutComments(text.slice(last.range.end, node.range.start));
    const isInList = between.trim() === ",";
    if (placed.hasAddress && !isInList) break;
    last = node;
  }
  return last;
}

function restoreCommands(
  source: Project["documents"][number],
  { at, component }: Extract<MapEdit, { kind: "restore" }>,
  parent: ComponentNode | undefined,
): Translated {
  const hasFolder = component.properties?.[FOLDER] !== undefined;
  const declarations = hasFolder ? folderDeclaration(source.nodes, source.id) : [];
  if (component.kind !== "field") {
    const { parent: around, after } = statementAt(source.nodes, at);
    if (!after) return STALE;
    return [
      ...declarations,
      { kind: "insertComponent", documentId: source.id, parent: around, after, component },
    ];
  }
  return parent ? [{ kind: "insertComponent", documentId: source.id, parent, component }] : STALE;
}

/** A text of more than one line gets the line breaks of the file. */
function withBreaks(value: PropertyValue | undefined, lineBreak: string) {
  if (typeof value !== "object" || !("text" in value)) return value;
  return { text: value.text.replaceAll(/\r?\n/gu, lineBreak) };
}

function commandsFor(
  source: Project["documents"][number],
  edit: Exclude<SimpleEdit, { kind: "addRegister" }>,
  target: Target,
): Translated {
  const { instance, component } = target;
  if (edit.kind === "name") return [{ kind: "rename", target: instance, name: edit.name }];
  if (edit.kind === "bits") return bitCommands(instance, edit.from, edit.to);
  if (edit.kind === "reset") return resetCommands(target, edit.value);
  if (edit.kind === "offset") {
    const place = { target: instance, slot: "address" } as const;
    if (edit.offset === undefined) return [{ kind: "removeExpression", ...place }];
    const expression = numberLike(instance.address?.text ?? "", edit.offset);
    return [{ kind: "replaceExpression", ...place, expression }];
  }
  if (edit.kind === "folder") {
    const commands = folderCommands(target, edit.path);
    if (typeof commands === "string" || edit.path.length === 0) return commands;
    return [...folderDeclaration(source.nodes, source.id), ...commands];
  }
  if (edit.kind === "property") {
    const lineBreak = lineBreakAt(source.text, edit.at.own.from);
    const value = withBreaks(edit.value, lineBreak);
    if (edit.property === "encode" && typeof value === "object" && "word" in value)
      return propertyCommands(target, "encode", { word: identifier(value.word) });
    return propertyCommands(target, edit.property, value);
  }
  if (edit.kind === "software") return softwareCommands(target, edit.from, edit.to);
  if (edit.kind === "restore") return restoreCommands(source, edit, component);
  if (edit.kind === "assign") {
    const { shown } = target;
    if (!shown) return STALE;
    return Object.entries(edit.values).map(
      ([name, expression]) =>
        ({ kind: "setInstanceProperty", target: shown, property: name, expression }) as const,
    );
  }
  if (!component) return STALE;
  return [
    {
      kind: "insertComponent",
      documentId: source.id,
      parent: component,
      component: {
        kind: "field",
        instance: edit.name,
        range: { msb: String(edit.bit), lsb: String(edit.bit) },
        properties: { sw: "rw", hw: "r", reset: "0x0" },
      },
    },
  ];
}

/** Why the text has no such declaration: a macro writes it, or the text is another one now. */
export function reasonWithout({ documents: [source] }: Project, at: Declared | undefined) {
  const written = at && source?.text.slice(at.user.from, at.user.to);
  return written?.includes("`") === true ? NOT_WRITTEN : STALE;
}

/** The parts of the text that some edits are for, each once. */
export function instancesFor(
  project: Project,
  edits: readonly MapEdit[],
): ReadonlyMap<InstanceNode, Declared> | string {
  const targets = new Map<InstanceNode, Declared>();
  for (const { at } of edits) {
    const found = at && findIn(project.documents[0]?.nodes ?? [], at);
    if (!found) return reasonWithout(project, at);
    targets.set(found.instance, at);
  }
  return targets;
}

/** An edit that the commands of the library can make at once. The other ones have their own ways. */
export type SimpleEdit = Exclude<MapEdit, { kind: "delete" | "enum" }>;

/** The commands of the library for edits of the map, or a short reason against them. */
export function commandsOf(
  project: Project,
  edits: readonly SimpleEdit[],
  analysis?: Analysis,
): Translated {
  const [source] = project.documents;
  if (!source) return STALE;
  const { nodes } = source;
  const map = analysis?.status === "failed" ? undefined : analysis?.map;
  const found = edits.map(({ at }) => at && findIn(nodes, at));
  const starts = found.flatMap((one) => (one ? [one.instance.range.start] : []));
  const instances = instancesAt(map, new Set(starts));
  const commands = joined(
    edits.map((edit, index) => {
      const one = found[index];
      const same = (one && instances.get(one.instance.range.start)) ?? [];
      const shown = instanceOf(same, edit.at);
      if (edit.at && !one) return reasonWithout(project, edit.at);
      if (edit.kind === "addRegister") return insertRegister(source, edit, shown);
      if (!one) return STALE;
      return commandsFor(source, edit, { ...one, nodes, shown, same, map });
    }),
  );
  if (typeof commands === "string") return commands;
  const declaration = commands.find(({ kind }) => kind === "declareProperty");
  return commands.filter(
    (command) => command.kind !== "declareProperty" || command === declaration,
  );
}
