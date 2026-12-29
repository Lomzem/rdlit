import type {
  FieldInstance,
  Instance,
  ReferenceValue,
  RegisterMap,
  SourceProvenance,
} from "@lomzem/rdl";
import { codeOf, EFFECT_PROPERTIES, READ_EFFECTS, WRITE_EFFECTS, type Software } from "./access.ts";
import { SEPARATOR } from "./columns.ts";

/** An instance that has a node in the columns. */
export type Node = Exclude<Instance, { kind: "field" | "signal" }>;
export type Span = readonly [from: number, to: number];

export function known(instance: Instance, property: string) {
  const value = instance.properties[property];
  return value?.state === "known" ? value.value : undefined;
}

export function isSet(instance: Instance, property: string) {
  const value = known(instance, property);
  return value?.kind === "boolean" && value.value;
}

export function memberOf(instance: Instance, property: string) {
  const value = known(instance, property);
  return value?.kind === "enum" ? value.memberName : undefined;
}

/** The name of a folder comes from the property that tools use to group registers. */
export function groupOf(instance: Instance) {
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

export function softwareCode(field: FieldInstance) {
  return codeOf(softwareIn(field));
}

/** The folder can also have the name of what is around the register, and then this has none. */
export const NODE_SETTINGS = ["name", "desc", "accesswidth", "shared", "doc_group"];
export const FIELD_SETTINGS = [
  "name",
  "desc",
  "encode",
  "onread",
  "onwrite",
  "we",
  "counter",
  "intr",
];

/** What the form of the properties shows. Most declarations set none of them. */
export function settingsOf(instance: Instance, names: readonly string[]) {
  const set = names.flatMap((name) => {
    const property = instance.properties[name];
    if (property?.state !== "known") return [];
    if (property.origin === "builtin" || property.origin === "derived") return [];
    if (name === "doc_group") return [[name, property.origin]];
    const { value } = property;
    if (value.kind === "string") return [[name, value.value]];
    if (value.kind === "boolean") return value.value ? [[name, "true"]] : [];
    if (value.kind === "enum") return [[name, value.memberName]];
    if (value.kind === "enumType") return [[name, value.name]];
    if (value.kind === "reference") return [[name, referenceName(value)]];
    return value.kind === "integer" ? [[name, value.value.toString()]] : [[name, "…"]];
  });
  return set.flat().join(SEPARATOR);
}

function referenceName({ path, property }: ReferenceValue) {
  const name = path.at(-1)?.name ?? "";
  return property === undefined ? name : `${name}->${property}`;
}

/** The name of the signal or the field that gives the reset. */
export function resetSourceOf({ properties: { reset } }: FieldInstance) {
  if (reset?.state !== "known" || reset.value.kind !== "reference") return "";
  return referenceName(reset.value);
}

/** The ranges of a register win over its address map, and a field of one bit does not tell. */
export function isFromMsb(node: Node, around: boolean) {
  if (node.kind === "addrmap") return isSet(node, "msb0");
  const wide = node.children.filter(isField).find(({ msb, lsb }) => msb !== lsb);
  return wide ? wide.msb < wide.lsb : around;
}

function spanOf(provenance: SourceProvenance | undefined): Span | undefined {
  return provenance && [provenance.range.start, provenance.range.end];
}

export function contains([from, to]: Span, inner: Span) {
  return from <= inner[0] && inner[1] <= to;
}

/** The places of an instance belong to a map, because maps of later texts can share it. */
export type PlacedMap = Pick<RegisterMap, "roots" | "source" | "definition" | "propertySource">;

/** An inline type and its instance are one declaration. A named type stands alone. */
export function declarationOf(map: PlacedMap, instance: Instance): { own: Span; type: Span } {
  const definition = spanOf(map.definition(instance));
  const place = spanOf(map.source(instance)) ?? definition ?? [0, 0];
  const type = definition ?? place;
  return { own: contains(type, place) ? type : place, type };
}

const EFFECTS = Object.values(EFFECT_PROPERTIES).flat();
export const EDITED = [...new Set(["reset", "sw", "hw", ...EFFECTS, ...FIELD_SETTINGS])];

/**
 * What an instance has beside its type: the reset of a field, and all assignments to it. Of the
 * values at the instance itself, this has only those with these names.
 */
export function ownOf(map: PlacedMap, instance: Instance, names: readonly string[]) {
  const place = spanOf(map.source(instance));
  const { properties } = instance;
  const isDynamic = (name: string) => {
    const property = properties[name];
    return property?.state === "known" && property.origin === "dynamic";
  };
  const others = Object.keys(properties).filter((name) => isDynamic(name) && !names.includes(name));
  const own = [...names, ...others].flatMap((name) => {
    const property = properties[name];
    const span = property?.state === "known" && spanOf(map.propertySource(instance, name));
    if (!span) return [];
    if (property.origin === "dynamic") return [`${name}@${span[0]}`];
    return place && contains(place, span) ? [name] : [];
  });
  return own.join(SEPARATOR);
}

/** The library gives a type without a name the name of its instance. */
export function namedType({ name, typeName = "" }: Instance) {
  return typeName === name ? "" : typeName;
}

export function isNode(instance: Instance): instance is Node {
  return instance.kind !== "field" && instance.kind !== "signal";
}

export function isField(instance: Instance): instance is FieldInstance {
  return instance.kind === "field";
}

export function dimensionsOf({ dimensions }: Instance) {
  return dimensions.map((size) => `[${size}]`).join("");
}

export function hasGroup(node: Node): boolean {
  if (groupOf(node) !== undefined) return true;
  return node.children.some((child) => isNode(child) && hasGroup(child));
}
