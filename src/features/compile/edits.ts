import {
  literal,
  type Analysis,
  type ComponentNode,
  type ComponentSpec,
  type EditCommand,
  type Instance,
  type InstanceNode,
  type Project,
  type SyntaxNode,
} from "@lomzem/rdl";
import { baseCode, WRITE_CODES } from "./columns.ts";
import type { Span } from "./sheet.ts";

/** Where the text declares a register or a field that the map shows. */
export interface Declared {
  readonly own: Span;
  /** The same place as `own`, or the named type. */
  readonly type: Span;
  readonly name: string;
}

export type PropertyValue =
  | bigint
  | true
  | { readonly text: string }
  /** A word of the language, for example `rclr`. */
  | { readonly word: string };

/** One change, in the terms of the map. The numbers in `at` are places in the current text. */
export type MapEdit =
  | { readonly kind: "name"; readonly at: Declared; readonly name: string }
  /** The address of a register inside its container. */
  | { readonly kind: "offset"; readonly at: Declared; readonly offset: bigint }
  | {
      readonly kind: "bits";
      readonly at: Declared;
      readonly from: Bits;
      readonly to: Bits;
    }
  | { readonly kind: "reset"; readonly at: Declared; readonly value: bigint | undefined }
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
  | { readonly kind: "folder"; readonly at: Declared; readonly path: readonly string[] }
  | { readonly kind: "delete"; readonly at: Declared }
  | {
      readonly kind: "addField";
      readonly at: Declared;
      readonly name: string;
      readonly bit: number;
    }
  | {
      readonly kind: "addRegister";
      /** The register before the new one, unless the file has none. */
      readonly at: Declared | undefined;
      readonly name: string;
      readonly offset: bigint;
      readonly path: readonly string[];
    };

export interface Bits {
  readonly msb: number;
  readonly lsb: number;
}

/** The commands for an edit, or a short reason against it. */
type Translated = readonly EditCommand[] | string;

const STALE = "Source changed";
const NOT_WRITTEN = "Not in source";
const FOLDER = "doc_group";

function isAt(node: SyntaxNode, { from, to }: Span) {
  return node.range.start === from && node.range.end === to;
}

/** The nodes that contain a place, from the outer one to the inner one. */
function pathTo(nodes: readonly SyntaxNode[], span: Span): readonly SyntaxNode[] {
  const around = nodes.find(({ range }) => range.start <= span.from && span.to <= range.end);
  if (!around) return [];
  return [around, ...(isAt(around, span) ? [] : pathTo(around.children, span))];
}

function isComponent(node: SyntaxNode | undefined): node is ComponentNode {
  return node?.kind === "component";
}

interface Found {
  readonly instance: InstanceNode;
  readonly component: ComponentNode | undefined;
}

/** The text can be newer than the map, so the declaration may have changed its form. */
function findIn(nodes: readonly SyntaxNode[], { own, type, name }: Declared): Found | undefined {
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

function hexOf(value: bigint) {
  return `0x${value.toString(16).toUpperCase()}`;
}

/** A number in the notation of the one that it replaces. */
function numberLike(before: string, value: bigint) {
  if (/^\d+$/u.test(before)) return value.toString();
  const [, prefix = "", digits = ""] = /^(0x|\d+'h)([\da-f_]+)$/iu.exec(before) ?? [];
  if (!prefix) return hexOf(value);
  const written = value.toString(16);
  const cased = /[a-f]/u.test(digits) ? written : written.toUpperCase();
  return prefix + (digits.startsWith("0") ? cased.padStart(digits.length, "0") : cased);
}

function expressionOf(value: PropertyValue) {
  if (value === true) return undefined;
  if (typeof value === "bigint") return hexOf(value);
  return "text" in value ? literal(value.text) : value.word;
}

function property(target: ComponentNode, name: string, value: PropertyValue | undefined) {
  if (value === undefined) return { kind: "removeProperty", target, property: name } as const;
  return { kind: "setProperty", target, property: name, expression: expressionOf(value) } as const;
}

function hasOwn({ body }: ComponentNode, name: string) {
  return body.some((node) => node.kind === "assignment" && !node.default && node.property === name);
}

function bitCommands(target: InstanceNode, from: Bits, to: Bits): Translated {
  const { bitRange, bitWidth } = target;
  if (bitRange) {
    return (["msb", "lsb"] as const).flatMap((slot) =>
      from[slot] === to[slot]
        ? []
        : [{ kind: "replaceExpression", target, slot, expression: String(to[slot]) } as const],
    );
  }
  if (!bitWidth || from.lsb !== to.lsb) return NOT_WRITTEN;
  const width = String(to.msb - to.lsb + 1);
  return [{ kind: "replaceExpression", target, slot: { dimension: 0 }, expression: width }];
}

function resetCommands({ instance, component }: Found, value: bigint | undefined): Translated {
  if (instance.reset) {
    if (value === undefined) return NOT_WRITTEN;
    const expression = numberLike(instance.reset.text, value);
    return [{ kind: "replaceExpression", target: instance, expression }];
  }
  return component ? [property(component, "reset", value)] : NOT_WRITTEN;
}

function softwareCommands(component: ComponentNode, from: string, to: string) {
  const commands: EditCommand[] = [];
  if (baseCode(from) !== baseCode(to)) {
    commands.push(property(component, "sw", { word: baseCode(to) }));
  }
  const [effect] = Object.entries(WRITE_CODES).find(([, code]) => code === to) ?? [];
  if (effect !== undefined) {
    const short = ["woclr", "woset"].filter((name) => hasOwn(component, name));
    commands.push(...short.map((name) => property(component, name, undefined)));
    commands.push(property(component, "onwrite", { word: effect }));
  } else {
    const written = ["onwrite", "woclr", "woset"].filter((name) => hasOwn(component, name));
    commands.push(...written.map((name) => property(component, name, undefined)));
  }
  return commands;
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

/** One use of a named type gets its folder at that use, so the other uses keep theirs. */
function folderCommands(
  { instance, component }: Found,
  path: readonly string[],
  analysis: Analysis | undefined,
): Translated {
  const isInline = component?.instances.length === 1;
  if (isInline) {
    if (path.length > 0) {
      return [
        { kind: "setProperty", target: component, property: FOLDER, expression: literal(path) },
      ];
    }
    return hasOwn(component, FOLDER) ? [property(component, FOLDER, undefined)] : [];
  }
  const target = analysis && instanceOf(analysis, instance);
  if (!target) return STALE;
  return path.length > 0
    ? [{ kind: "setInstanceProperty", target, property: FOLDER, expression: literal(path) }]
    : [{ kind: "removeInstanceProperty", target, property: FOLDER }];
}

function instanceOf(analysis: Analysis, { range }: InstanceNode): Instance | undefined {
  if (analysis.status === "failed") return undefined;
  for (const instance of analysis.map.walk()) {
    const source = instance.source?.range;
    if (source?.start === range.start && source.end === range.end) return instance;
  }
  return undefined;
}

/**
 * The library can only insert before a statement. That would part the statement from a comment
 * above it, so then the new register goes to the end of its container.
 */
function insertRegister(
  { nodes, comments, id }: Project["documents"][number],
  { at, name, offset, path }: Extract<MapEdit, { kind: "addRegister" }>,
): Translated {
  const register: ComponentSpec = {
    kind: "reg",
    instance: name,
    address: hexOf(offset),
    ...(path.length > 0 && { properties: { [FOLDER]: literal(path) } }),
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
  const parent = pathTo(nodes, at.own).findLast(
    (node): node is ComponentNode => isComponent(node) && !isAt(node, at.own),
  );
  if (!parent) return STALE;
  const next = parent.body.find(({ range }) => range.start >= at.own.to);
  const hasComment = comments.some(
    ({ range }) => next && at.own.to <= range.start && range.end <= next.range.start,
  );
  const before = hasComment ? undefined : next;
  return [
    ...declarations,
    { kind: "insertComponent", documentId: id, parent, before, component: register },
  ];
}

function commandsFor(
  source: Project["documents"][number],
  edit: MapEdit,
  analysis: Analysis | undefined,
): Translated {
  if (edit.kind === "addRegister") return insertRegister(source, edit);
  const found = findIn(source.nodes, edit.at);
  if (!found) return STALE;
  const { instance, component } = found;
  if (edit.kind === "delete") return [{ kind: "delete", target: instance }];
  if (edit.kind === "name") return [{ kind: "rename", target: instance, name: edit.name }];
  if (edit.kind === "bits") return bitCommands(instance, edit.from, edit.to);
  if (edit.kind === "reset") return resetCommands(found, edit.value);
  if (edit.kind === "offset") {
    if (!instance.address) return NOT_WRITTEN;
    const expression = numberLike(instance.address.text, edit.offset);
    return [{ kind: "replaceExpression", target: instance, slot: "address", expression }];
  }
  if (edit.kind === "folder") {
    const commands = folderCommands(found, edit.path, analysis);
    if (typeof commands === "string" || edit.path.length === 0) return commands;
    return [...folderDeclaration(source.nodes, source.id), ...commands];
  }
  if (!component) return STALE;
  if (edit.kind === "property") return [property(component, edit.property, edit.value)];
  if (edit.kind === "software") return softwareCommands(component, edit.from, edit.to);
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

/** The commands of the library for edits of the map, or a short reason against them. */
export function commandsOf(
  project: Project,
  edits: readonly MapEdit[],
  analysis?: Analysis,
): Translated {
  const [source] = project.documents;
  if (!source) return STALE;
  const commands: EditCommand[] = [];
  for (const edit of edits) {
    const translated = commandsFor(source, edit, analysis);
    if (typeof translated === "string") return translated;
    commands.push(...translated);
  }
  const declaration = commands.find(({ kind }) => kind === "declareProperty");
  return commands.filter(
    (command) => command.kind !== "declareProperty" || command === declaration,
  );
}
