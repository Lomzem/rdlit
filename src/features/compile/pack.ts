import type {
  EnumMemberValue,
  FieldInstance,
  Instance,
  RegisterMap,
  SourceProvenance,
} from "@lomzem/rdl";
import {
  accessOf,
  ACCESSES,
  BREAK,
  digitsOf,
  KINDS,
  packed,
  SEPARATOR,
  WRITE_CODES,
  type Columns,
} from "./columns.ts";

type Node = Exclude<Instance, { kind: "field" | "signal" }>;
type Span = readonly [from: number, to: number];

class Strings {
  readonly #places = new Map<string, number>([["", 0]]);
  readonly #parts: string[] = [""];

  place(text: string) {
    const placed = this.#places.get(text);
    if (placed !== undefined) return placed;
    const place = this.#parts.length;
    this.#places.set(text, place);
    this.#parts.push(text);
    return place;
  }

  finish() {
    let end = 0;
    const ends = Uint32Array.from(this.#parts, ({ length }) => (end += length));
    return { strings: this.#parts.join(""), stringEnds: ends };
  }
}

function known(instance: Instance, property: string) {
  const value = instance.properties[property];
  return value?.state === "known" ? value.value : undefined;
}

function isSet(instance: Instance, property: string) {
  const value = known(instance, property);
  return value?.kind === "boolean" && value.value;
}

function memberOf(instance: Instance, property: string) {
  const value = known(instance, property);
  return value?.kind === "enum" ? value.memberName : undefined;
}

/** The name of a folder comes from the property that tools use to group registers. */
function groupOf(instance: Instance) {
  const value = known(instance, "doc_group");
  if (value?.kind !== "array" || value.elements.length === 0) return undefined;
  const names = value.elements.map((element) => (element.kind === "string" ? element.value : ""));
  return names.join(" / ");
}

function softwareCode(field: FieldInstance) {
  const code = memberOf(field, "sw") ?? "rw";
  const effect =
    memberOf(field, "onwrite") ?? ["woclr", "woset"].find((name) => isSet(field, name));
  return (code.includes("w") && effect !== undefined && WRITE_CODES[effect]) || code;
}

const NODE_SETTINGS = ["desc", "accesswidth", "shared"];
const FIELD_SETTINGS = ["desc", "onread", "onwrite", "we", "counter", "intr"];

/** What the form of the properties shows. Most declarations set none of them. */
function settingsOf(instance: Instance, names: readonly string[]) {
  const set = names.flatMap((name) => {
    const property = instance.properties[name];
    if (property?.state !== "known") return [];
    if (property.origin === "builtin" || property.origin === "derived") return [];
    const { value } = property;
    if (value.kind === "string") return [[name, value.value]];
    if (value.kind === "boolean") return value.value ? [[name, "true"]] : [];
    if (value.kind === "enum") return [[name, value.memberName]];
    return value.kind === "integer" ? [[name, value.value.toString()]] : [[name, "…"]];
  });
  return set.flat().join(SEPARATOR);
}

function spanOf(provenance: SourceProvenance | undefined): Span | undefined {
  return provenance && [provenance.range.start, provenance.range.end];
}

function contains([from, to]: Span, inner: Span) {
  return from <= inner[0] && inner[1] <= to;
}

/** An inline type and its instance are one declaration. A named type stands alone. */
function declarationOf({ source, definition }: Instance): { own: Span; type: Span } {
  const instance = spanOf(source) ?? spanOf(definition) ?? [0, 0];
  const type = spanOf(definition) ?? instance;
  return { own: contains(type, instance) ? type : instance, type };
}

const EDITED = [...new Set(["reset", "sw", "hw", ...FIELD_SETTINGS])];

/** What a field has beside its type: the reset at the instance, or an assignment to it. */
function ownOf(field: FieldInstance, { own, type }: { own: Span; type: Span }) {
  const names = EDITED.flatMap((name) => {
    const property = field.properties[name];
    const span = property?.state === "known" && spanOf(property.provenance);
    if (!span) return [];
    if (property.origin === "dynamic") return [`${name}@${span[0]}`];
    return contains(own, span) && !contains(type, span) ? [name] : [];
  });
  return names.join(SEPARATOR);
}

/** The library gives a type without a name the name of its instance. */
function namedType({ name, typeName = "" }: Instance) {
  return typeName === name ? "" : typeName;
}

function isNode(instance: Instance): instance is Node {
  return instance.kind !== "field" && instance.kind !== "signal";
}

function isField(instance: Instance): instance is FieldInstance {
  return instance.kind === "field";
}

function dimensionsOf({ dimensions }: Instance) {
  return dimensions.map((size) => `[${size}]`).join("");
}

function hasGroup(node: Node): boolean {
  if (groupOf(node) !== undefined) return true;
  return node.children.some((child) => isNode(child) && hasGroup(child));
}

interface Around {
  readonly parent: number;
  readonly path: readonly string[];
  /** The array sizes and the stride of the containers that have no row. */
  readonly dimensions: string;
  readonly stride: bigint | undefined;
}

class Packer {
  readonly #strings = new Strings();
  readonly #nodes = {
    kind: numbers(),
    parent: numbers(),
    end: numbers(),
    nameId: numbers(),
    count: numbers(),
    dimensionsId: numbers(),
    width: numbers(),
    folderId: numbers(),
    flat: numbers(),
    fieldStart: numbers(),
    nodeSettingsId: numbers(),
    typeNameId: numbers(),
    nodeFrom: numbers(),
    nodeTo: numbers(),
    typeFrom: numbers(),
    typeTo: numbers(),
  };
  readonly #fields = {
    fieldNameId: numbers(),
    msb: numbers(),
    lsb: numbers(),
    fieldAccess: numbers(),
    softwareId: numbers(),
    hardwareId: numbers(),
    resetId: numbers(),
    fieldSettingsId: numbers(),
    fieldTypeNameId: numbers(),
    fieldOwnId: numbers(),
    enumeration: numbers(),
    fieldFrom: numbers(),
    fieldTo: numbers(),
    fieldTypeFrom: numbers(),
    fieldTypeTo: numbers(),
  };
  readonly #addresses: bigint[] = [];
  readonly #strides: bigint[] = [];
  readonly #enums = new Map<string, number>();
  readonly #enumStart = [0];
  readonly #memberNames = numbers();
  readonly #memberValues = numbers();
  readonly #spans: { span: Span; node: number; field: number }[] = [];
  readonly #declared = new Set<string>();
  readonly #entries: { node: number; address: bigint; parts: readonly string[] }[] = [];

  constructor(map: Pick<RegisterMap, "roots">) {
    for (const root of map.roots) {
      if (!isNode(root)) continue;
      const around = { parent: -1, path: [], dimensions: "", stride: undefined };
      if (root.kind === "addrmap") {
        for (const child of root.children) this.#add(child, around, root.name);
      } else this.#add(root, around, "");
    }
    this.#nodes.fieldStart.push(this.#fields.msb.length);
  }

  #add(node: Instance, around: Around, top: string) {
    if (!isNode(node)) return;
    const index = this.#nodes.kind.length;
    const flat = node.kind !== "reg" && hasGroup(node);
    const folder = groupOf(node) ?? (around.path.length > 0 ? around.path.join(" / ") : top);
    const dimensions = around.dimensions + dimensionsOf(node);
    const stride = node.stride ?? around.stride;
    const { own, type } = declarationOf(node);

    this.#nodes.kind.push(KINDS.indexOf(node.kind));
    this.#nodes.parent.push(around.parent);
    this.#nodes.end.push(index + 1);
    this.#nodes.nameId.push(this.#strings.place(node.name));
    this.#nodes.count.push(node.dimensions.reduce((product, size) => product * Number(size), 1));
    this.#nodes.dimensionsId.push(this.#strings.place(dimensions));
    this.#nodes.width.push(node.kind === "reg" ? Number(node.regWidth) : 0);
    this.#nodes.folderId.push(this.#strings.place(folder));
    this.#nodes.flat.push(Number(flat));
    this.#nodes.fieldStart.push(this.#fields.msb.length);
    this.#nodes.nodeSettingsId.push(this.#strings.place(settingsOf(node, NODE_SETTINGS)));
    this.#nodes.typeNameId.push(this.#strings.place(namedType(node)));
    this.#nodes.nodeFrom.push(own[0]);
    this.#nodes.nodeTo.push(own[1]);
    this.#nodes.typeFrom.push(type[0]);
    this.#nodes.typeTo.push(type[1]);
    this.#addresses.push(BigInt.asUintN(64, node.address));
    this.#strides.push(BigInt.asUintN(64, stride ?? node.size));
    this.#declare(own, index, -1);
    this.#declare(type, index, -1);

    if (node.kind === "reg") {
      const fields = node.children.filter(isField).toSorted((a, b) => b.msb - a.msb);
      for (const field of fields) this.#addField(field, index);
      this.#addSearch(node, folder, fields, index);
      return;
    }
    const inner = {
      parent: index,
      path: flat ? around.path : [...around.path, node.name],
      dimensions: flat ? dimensions : "",
      stride: flat ? stride : undefined,
    };
    for (const child of node.children) this.#add(child, inner, top);
    this.#nodes.end[index] = this.#nodes.kind.length;
  }

  #addField(field: FieldInstance, node: number) {
    const index = this.#fields.msb.length;
    const software = softwareCode(field);
    const declaration = declarationOf(field);
    const { own, type } = declaration;
    this.#fields.fieldNameId.push(this.#strings.place(field.name + dimensionsOf(field)));
    this.#fields.msb.push(field.msb);
    this.#fields.lsb.push(field.lsb);
    this.#fields.fieldAccess.push(ACCESSES.indexOf(accessOf(software)));
    this.#fields.softwareId.push(this.#strings.place(software));
    this.#fields.hardwareId.push(this.#strings.place(memberOf(field, "hw") ?? "rw"));
    this.#fields.resetId.push(this.#strings.place(field.reset?.toString() ?? ""));
    this.#fields.fieldSettingsId.push(this.#strings.place(settingsOf(field, FIELD_SETTINGS)));
    this.#fields.fieldTypeNameId.push(this.#strings.place(namedType(field)));
    this.#fields.fieldOwnId.push(this.#strings.place(ownOf(field, declaration)));
    this.#fields.enumeration.push(this.#enumOf(field));
    this.#fields.fieldFrom.push(own[0]);
    this.#fields.fieldTo.push(own[1]);
    this.#fields.fieldTypeFrom.push(type[0]);
    this.#fields.fieldTypeTo.push(type[1]);
    this.#declare(own, node, index);
    this.#declare(type, node, index);
  }

  #enumOf(field: FieldInstance) {
    const encode = known(field, "encode");
    if (encode?.kind !== "enumType") return 0;
    const key = keyOf(encode.name, encode.members);
    const seen = this.#enums.get(key);
    if (seen !== undefined) return seen;
    for (const { name, value } of encode.members) {
      this.#memberNames.push(this.#strings.place(name));
      this.#memberValues.push(this.#strings.place(value.toString()));
    }
    this.#enumStart.push(this.#memberNames.length);
    this.#enums.set(key, this.#enums.size + 1);
    return this.#enums.size;
  }

  /** Several instances can share a declaration. The first one stands for it. */
  #declare(span: Span, node: number, field: number) {
    const key = span.join(":");
    if (this.#declared.has(key)) return;
    this.#declared.add(key);
    this.#spans.push({ span, node, field });
  }

  #addSearch(node: Node, folder: string, fields: readonly FieldInstance[], index: number) {
    const digits = digitsOf(node.address).toLowerCase();
    const names = fields.map(({ name }) => packed(name)).join(BREAK);
    const parts = [packed(node.name), packed(folder), digits, names];
    this.#entries.push({ node: index, address: node.address, parts });
  }

  #sortedSearch() {
    const entries = this.#entries.toSorted((a, b) => Number(a.address - b.address));
    const texts = entries.flatMap(({ parts }) => parts.map((part) => part + BREAK));
    let end = 0;
    return {
      search: texts.join(""),
      searchNode: Uint32Array.from(entries, ({ node }) => node),
      searchParts: Uint32Array.from([0, ...texts.map(({ length }) => (end += length))]),
    };
  }

  #sortedSpans() {
    const spans = this.#spans.toSorted((a, b) => a.span[0] - b.span[0] || b.span[1] - a.span[1]);
    const around: number[] = [];
    const parents = spans.map(({ span }, index) => {
      while (around.length > 0 && !contains(spans[around.at(-1) ?? 0]?.span ?? span, span)) {
        around.pop();
      }
      const parent = around.at(-1) ?? -1;
      around.push(index);
      return parent;
    });
    return {
      spanFrom: Uint32Array.from(spans, ({ span }) => span[0]),
      spanTo: Uint32Array.from(spans, ({ span }) => span[1]),
      spanParent: Int32Array.from(parents),
      spanNode: Uint32Array.from(spans, ({ node }) => node),
      spanField: Int32Array.from(spans, ({ field }) => field),
    };
  }

  finish(): Columns {
    const nodes = this.#nodes;
    const fields = this.#fields;
    return {
      ...this.#strings.finish(),
      kind: Uint8Array.from(nodes.kind),
      parent: Int32Array.from(nodes.parent),
      end: Uint32Array.from(nodes.end),
      nameId: Uint32Array.from(nodes.nameId),
      address: BigUint64Array.from(this.#addresses),
      stride: BigUint64Array.from(this.#strides),
      count: Uint32Array.from(nodes.count),
      dimensionsId: Uint32Array.from(nodes.dimensionsId),
      width: Uint32Array.from(nodes.width),
      folderId: Uint32Array.from(nodes.folderId),
      flat: Uint8Array.from(nodes.flat),
      fieldStart: Uint32Array.from(nodes.fieldStart),
      nodeSettingsId: Uint32Array.from(nodes.nodeSettingsId),
      typeNameId: Uint32Array.from(nodes.typeNameId),
      nodeFrom: Uint32Array.from(nodes.nodeFrom),
      nodeTo: Uint32Array.from(nodes.nodeTo),
      typeFrom: Uint32Array.from(nodes.typeFrom),
      typeTo: Uint32Array.from(nodes.typeTo),
      fieldNameId: Uint32Array.from(fields.fieldNameId),
      msb: Uint32Array.from(fields.msb),
      lsb: Uint32Array.from(fields.lsb),
      fieldAccess: Uint8Array.from(fields.fieldAccess),
      softwareId: Uint32Array.from(fields.softwareId),
      hardwareId: Uint32Array.from(fields.hardwareId),
      resetId: Uint32Array.from(fields.resetId),
      fieldSettingsId: Uint32Array.from(fields.fieldSettingsId),
      fieldTypeNameId: Uint32Array.from(fields.fieldTypeNameId),
      fieldOwnId: Uint32Array.from(fields.fieldOwnId),
      enumeration: Uint32Array.from(fields.enumeration),
      fieldFrom: Uint32Array.from(fields.fieldFrom),
      fieldTo: Uint32Array.from(fields.fieldTo),
      fieldTypeFrom: Uint32Array.from(fields.fieldTypeFrom),
      fieldTypeTo: Uint32Array.from(fields.fieldTypeTo),
      enumStart: Uint32Array.from(this.#enumStart),
      memberNameId: Uint32Array.from(this.#memberNames),
      memberValueId: Uint32Array.from(this.#memberValues),
      ...this.#sortedSpans(),
      ...this.#sortedSearch(),
    };
  }
}

function numbers(): number[] {
  return [];
}

function keyOf(name: string, members: readonly EnumMemberValue[]) {
  return JSON.stringify([name, members.map((member) => [member.name, member.value.toString()])]);
}

export function pack(map: Pick<RegisterMap, "roots">): Columns {
  return new Packer(map).finish();
}
