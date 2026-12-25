import type {
  Analysis,
  EnumMemberValue,
  FieldInstance,
  Instance,
  Project,
  RegisterMap,
  SourceProvenance,
} from "@lomzem/rdl";
import { assignedNames } from "./deletions.ts";
import { differencesOf, NO_DIFFERENCES, placeOf, type Differences } from "./differences.ts";
import {
  accessOf,
  ACCESSES,
  codeOf,
  READ_EFFECTS,
  WRITE_EFFECTS,
  type Software,
} from "./access.ts";
import { hintsOf } from "./hints.ts";
import { countUpTo } from "./sheet.ts";
import { Strings } from "./strings.ts";
import { BREAK, digitsOf, KINDS, packed, SEPARATOR, type Columns } from "./columns.ts";

/** An instance that has a node in the columns. */
export type Node = Exclude<Instance, { kind: "field" | "signal" }>;
type Span = readonly [from: number, to: number];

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

/** Some effects have a property of their own beside `onread` and `onwrite`. */
function effectOf(
  field: FieldInstance,
  property: string,
  effects: Readonly<Record<string, string>>,
) {
  return memberOf(field, property) ?? Object.keys(effects).find((own) => isSet(field, own));
}

/** What the properties of a field say about the software side. */
export function softwareIn(field: FieldInstance): Software {
  return {
    sw: memberOf(field, "sw") ?? "rw",
    onwrite: effectOf(field, "onwrite", WRITE_EFFECTS),
    onread: effectOf(field, "onread", READ_EFFECTS),
  };
}

/** The folder can also have the name of what is around the register, and then this has none. */
const NODE_SETTINGS = ["desc", "accesswidth", "shared", "doc_group"];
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

/** The name of the signal or the field that gives the reset. */
function resetSourceOf({ properties: { reset } }: FieldInstance) {
  if (reset?.state !== "known" || reset.value.kind !== "reference") return "";
  const { path, property } = reset.value;
  const name = path.at(-1)?.name ?? "";
  return property === undefined ? name : `${name}->${property}`;
}

/** The ranges of a register win over its address map, and a field of one bit does not tell. */
function isFromMsb(node: Node, around: boolean) {
  if (node.kind === "addrmap") return isSet(node, "msb0");
  const wide = node.children.filter(isField).find(({ msb, lsb }) => msb !== lsb);
  return wide ? wide.msb < wide.lsb : around;
}

function spanOf(provenance: SourceProvenance | undefined): Span | undefined {
  return provenance && [provenance.range.start, provenance.range.end];
}

function contains([from, to]: Span, inner: Span) {
  return from <= inner[0] && inner[1] <= to;
}

/** The places of an instance belong to a map, because maps of later texts can share it. */
type PlacedMap = Pick<RegisterMap, "roots" | "source" | "definition" | "propertySource">;

/** An inline type and its instance are one declaration. A named type stands alone. */
function declarationOf(map: PlacedMap, instance: Instance): { own: Span; type: Span } {
  const definition = spanOf(map.definition(instance));
  const place = spanOf(map.source(instance)) ?? definition ?? [0, 0];
  const type = definition ?? place;
  return { own: contains(type, place) ? type : place, type };
}

const EDITED = [...new Set(["reset", "sw", "hw", ...FIELD_SETTINGS])];

/** What an instance has beside its type: the reset of a field, or an assignment to it. */
function ownOf(map: PlacedMap, instance: Instance, names: readonly string[]) {
  const place = spanOf(map.source(instance));
  const own = names.flatMap((name) => {
    const property = instance.properties[name];
    const span = property?.state === "known" && spanOf(map.propertySource(instance, name));
    if (!span) return [];
    if (property.origin === "dynamic") return [`${name}@${span[0]}`];
    return place && contains(place, span) ? [name] : [];
  });
  return own.join(SEPARATOR);
}

/** The library gives a type without a name the name of its instance. */
function namedType({ name, typeName = "" }: Instance) {
  return typeName === name ? "" : typeName;
}

export function isNode(instance: Instance): instance is Node {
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
  /** Whether the address map around it counts bits from the most significant one. */
  readonly msb0: boolean;
  /** How far `systemrdl-compiler` moves all of it. */
  readonly shift: bigint;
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
    msb0: numbers(),
    folderId: numbers(),
    flat: numbers(),
    fieldStart: numbers(),
    nodeSettingsId: numbers(),
    nodeOwnId: numbers(),
    nodeAssigned: numbers(),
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
    fieldAssigned: numbers(),
    resetSourceId: numbers(),
    enumeration: numbers(),
    fieldFrom: numbers(),
    fieldTo: numbers(),
    fieldTypeFrom: numbers(),
    fieldTypeTo: numbers(),
  };
  readonly #addresses: bigint[] = [];
  readonly #strides: bigint[] = [];
  readonly #addressShifts: bigint[] = [];
  readonly #strideShifts: bigint[] = [];
  readonly #map: PlacedMap;
  readonly #differences: Differences;
  readonly #enums = new Map<string, number>();
  readonly #enumStart = [0];
  readonly #memberNames = numbers();
  readonly #memberValues = numbers();
  readonly #spans: { span: Span; node: number; field: number }[] = [];
  readonly #declared = new Set<string>();
  readonly #instances: Node[] = [];
  readonly #fieldInstances: FieldInstance[] = [];
  readonly #entries: { node: number; address: bigint; parts: readonly string[] }[] = [];

  readonly #assigned: readonly number[];

  constructor(map: PlacedMap, differences: Differences, assigned: readonly number[]) {
    this.#map = map;
    this.#differences = differences;
    this.#assigned = assigned;
    for (const root of map.roots) {
      if (!isNode(root)) continue;
      const msb0 = isFromMsb(root, false);
      const around = { parent: -1, path: [], dimensions: "", stride: undefined, msb0, shift: 0n };
      if (root.kind === "addrmap") {
        this.#addAll(root, around, root.name);
      } else this.#add(root, around, "");
    }
    this.#nodes.fieldStart.push(this.#fields.msb.length);
  }

  /** How many assignments refer to the name of an instance. */
  #assignedTo(instance: Instance) {
    const source = this.#map.source(instance);
    if (!source || this.#assigned.length === 0) return 0;
    const { start, end } = source.range;
    return countUpTo(this.#assigned, end - 1) - countUpTo(this.#assigned, start - 1);
  }

  /** A declaration that moves takes its next siblings with it. */
  #addAll({ children }: Node, around: Around, top: string) {
    let [distance, later] = [0n, 0];
    for (const child of children.filter(isNode)) {
      const place = placeOf(this.#map.source(child)?.range.start ?? 0, child.name);
      const shift = this.#differences.offsets.get(place);
      if (shift) [distance, later] = [shift.distance, shift.later];
      else if (later > 0) later -= 1;
      else distance = 0n;
      this.#add(child, { ...around, shift: around.shift + distance }, top);
    }
  }

  #add(node: Node, around: Around, top: string) {
    const index = this.#nodes.kind.length;
    const flat = node.kind !== "reg" && hasGroup(node);
    const folder = groupOf(node) ?? (around.path.length > 0 ? around.path.join(" / ") : top);
    const dimensions = around.dimensions + dimensionsOf(node);
    /** A container names its own elements, and a register all the elements around it. */
    const shownDimensions = node.kind === "reg" ? dimensions : dimensionsOf(node);
    const stride = node.stride ?? around.stride;
    const msb0 = isFromMsb(node, around.msb0);
    const { own, type } = declarationOf(this.#map, node);

    this.#instances.push(node);
    this.#nodes.kind.push(KINDS.indexOf(node.kind));
    this.#nodes.parent.push(around.parent);
    this.#nodes.end.push(index + 1);
    this.#nodes.nameId.push(this.#strings.place(node.name));
    this.#nodes.count.push(node.dimensions.reduce((product, size) => product * Number(size), 1));
    this.#nodes.dimensionsId.push(this.#strings.place(shownDimensions));
    this.#nodes.width.push(node.kind === "reg" ? node.regWidth : 0);
    this.#nodes.msb0.push(Number(msb0));
    this.#nodes.folderId.push(this.#strings.place(folder));
    this.#nodes.flat.push(Number(flat));
    this.#nodes.fieldStart.push(this.#fields.msb.length);
    this.#nodes.nodeSettingsId.push(this.#strings.place(settingsOf(node, NODE_SETTINGS)));
    this.#nodes.nodeOwnId.push(this.#strings.place(ownOf(this.#map, node, NODE_SETTINGS)));
    this.#nodes.nodeAssigned.push(this.#assignedTo(node));
    this.#nodes.typeNameId.push(this.#strings.place(namedType(node)));
    this.#nodes.nodeFrom.push(own[0]);
    this.#nodes.nodeTo.push(own[1]);
    this.#nodes.typeFrom.push(type[0]);
    this.#nodes.typeTo.push(type[1]);
    this.#addresses.push(BigInt.asUintN(64, node.address));
    this.#strides.push(BigInt.asUintN(64, stride ?? node.size));
    const place = placeOf(this.#map.source(node)?.range.start ?? 0, node.name);
    this.#addressShifts.push(around.shift);
    this.#strideShifts.push(this.#differences.strides.get(place) ?? 0n);
    this.#declare(own, index, -1);
    this.#declare(type, index, -1);

    if (node.kind === "reg") {
      const first = msb0 ? 1 : -1;
      const fields = node.children.filter(isField).toSorted((a, b) => first * (a.msb - b.msb));
      const highest = node.regWidth - 1;
      const fromLsb = (bit: number) => (msb0 ? Math.max(0, highest - bit) : bit);
      for (const field of fields) this.#addField(field, index, fromLsb);
      this.#addSearch(node, folder, fields, index);
      return;
    }
    const inner = {
      parent: index,
      path: [...around.path, node.name],
      dimensions: flat ? dimensions : "",
      stride: flat ? stride : undefined,
      msb0,
      shift: around.shift,
    };
    this.#addAll(node, inner, top);
    this.#nodes.end[index] = this.#nodes.kind.length;
  }

  #addField(field: FieldInstance, node: number, fromLsb: (bit: number) => number) {
    const index = this.#fields.msb.length;
    const code = codeOf(softwareIn(field));
    const { own, type } = declarationOf(this.#map, field);
    this.#fieldInstances.push(field);
    this.#fields.fieldNameId.push(this.#strings.place(field.name + dimensionsOf(field)));
    this.#fields.msb.push(fromLsb(field.msb));
    this.#fields.lsb.push(fromLsb(field.lsb));
    this.#fields.fieldAccess.push(ACCESSES.indexOf(accessOf(code)));
    this.#fields.softwareId.push(this.#strings.place(code));
    this.#fields.hardwareId.push(this.#strings.place(memberOf(field, "hw") ?? "rw"));
    this.#fields.resetId.push(this.#strings.place(field.reset?.toString() ?? ""));
    this.#fields.fieldSettingsId.push(this.#strings.place(settingsOf(field, FIELD_SETTINGS)));
    this.#fields.fieldTypeNameId.push(this.#strings.place(namedType(field)));
    this.#fields.fieldOwnId.push(this.#strings.place(ownOf(this.#map, field, EDITED)));
    this.#fields.fieldAssigned.push(this.#assignedTo(field));
    this.#fields.resetSourceId.push(this.#strings.place(resetSourceOf(field)));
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

  #shifted() {
    let end = 0;
    return this.#addressShifts.flatMap((shift, node) => {
      if (this.#strideShifts[node] !== 0n) end = Math.max(end, this.#nodes.end[node] ?? 0);
      return shift !== 0n || node < end ? [node] : [];
    });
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

  /** What stands behind each place of the columns. */
  get packed() {
    return { nodes: this.#instances, fields: this.#fieldInstances };
  }

  finish(): Omit<Columns, "hints"> {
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
      addressShift: BigInt64Array.from(this.#addressShifts),
      strideShift: BigInt64Array.from(this.#strideShifts),
      shiftedNode: Uint32Array.from(this.#shifted()),
      notes: this.#differences.notes,
      count: Uint32Array.from(nodes.count),
      dimensionsId: Uint32Array.from(nodes.dimensionsId),
      width: Uint32Array.from(nodes.width),
      msb0: Uint8Array.from(nodes.msb0),
      folderId: Uint32Array.from(nodes.folderId),
      flat: Uint8Array.from(nodes.flat),
      fieldStart: Uint32Array.from(nodes.fieldStart),
      nodeSettingsId: Uint32Array.from(nodes.nodeSettingsId),
      nodeOwnId: Uint32Array.from(nodes.nodeOwnId),
      nodeAssigned: Uint32Array.from(nodes.nodeAssigned),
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
      fieldAssigned: Uint32Array.from(fields.fieldAssigned),
      resetSourceId: Uint32Array.from(fields.resetSourceId),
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

/** The columns of a map with the instances behind them, which cannot leave the Worker. */
export interface Packed {
  readonly map: RegisterMap;
  readonly columns: Columns;
  readonly nodes: readonly Node[];
  /** By the places in the columns of the fields. */
  readonly fields: readonly FieldInstance[];
}

export function pack(
  map: RegisterMap,
  differences = NO_DIFFERENCES,
  assigned: readonly number[] = [],
): Packed {
  const packer = new Packer(map, differences, assigned);
  return { map, columns: { ...packer.finish(), hints: [] }, ...packer.packed };
}

/** Everything that the page shows of a text. */
export function packedOf(
  project: Project,
  analysis: Exclude<Analysis, { status: "failed" }>,
): Packed {
  const { map, diagnostics } = analysis;
  const plain = pack(map, differencesOf(diagnostics), assignedNames(project, analysis));
  return { ...plain, columns: { ...plain.columns, hints: hintsOf(diagnostics) } };
}
