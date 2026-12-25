import type {
  ComponentSpec,
  Difference,
  FieldInstance,
  PropertyValue,
  RdlValue,
  RegInstance,
} from "@lomzem/rdl";
import { literal } from "@lomzem/rdl";
import { hexOf } from "#lib/hex.ts";
import { codeOf } from "./access.ts";
import { SOFTWARE, type Component, type Draft, type Row } from "./drafts.ts";
import { FOLDER, type MapEdit, type PropertyValue as Wanted } from "./edits.ts";
import { isField, softwareIn } from "./instances.ts";
import type { Side } from "./side.ts";

type WithoutPlace<Edit> = Edit extends MapEdit ? Omit<Edit, "at"> : never;

/** What gives a value back. The page knows the place in the current text. */
export type Undo = WithoutPlace<MapEdit>;

/** The words of these types belong to the language. Other ones need the name of their type. */
const WORDS = new Set([
  "accesstype",
  "addressingtype",
  "onreadtype",
  "onwritetype",
  "precedencetype",
]);

function wantedOf(value: RdlValue): Wanted | undefined {
  if (value.kind === "string") return { text: value.value };
  if (value.kind === "integer") return value.value;
  if (value.kind === "boolean") return value.value || { word: "false" };
  return value.kind === "enum" && WORDS.has(value.enumName)
    ? { word: value.memberName }
    : undefined;
}

function textsOf(value: RdlValue) {
  if (value.kind !== "array") return undefined;
  const texts = value.elements.flatMap((one) => (one.kind === "string" ? [one.value] : []));
  return texts.length === value.elements.length ? texts : undefined;
}

/** The value in the notation of the language, if it needs no other declaration. */
function expressionOf(value: RdlValue) {
  const texts = textsOf(value);
  if (texts) return literal(texts);
  const wanted = wantedOf(value);
  if (wanted === undefined) return undefined;
  if (typeof wanted !== "object") return literal(wanted);
  return "text" in wanted ? literal(wanted.text) : wanted.word;
}

/** Without a value in the text, the language gives one. */
function isWritten(property: PropertyValue) {
  return property.state === "known" && !["builtin", "derived"].includes(property.origin);
}

function isFromOutside(property: PropertyValue | undefined) {
  return property?.state === "known" && property.origin === "dynamic";
}

type Holder = Component | FieldInstance;

/** The old text set these properties for this instance alone, and now the type gives them. */
function wasAlone(names: readonly string[], before: Holder, after: Holder) {
  const isIn = ({ properties }: Holder) => names.some((name) => isFromOutside(properties[name]));
  return isIn(before) && !isIn(after);
}

function isDerived(property: PropertyValue | undefined) {
  return property?.state === "known" && property.origin === "derived";
}

/** An assignment can give each value but none. */
function assigned(names: readonly string[], before: Holder, after: Holder): Undo | undefined {
  const values = names.flatMap((name) => {
    const [old, now] = [before.properties[name], after.properties[name]];
    // Another one of the properties gives it.
    if (isDerived(old) || (old?.state !== "known" && isDerived(now))) return [];
    const isSet = old?.state === "known";
    const [text, other] = [old, now].map((one) =>
      one?.state === "known" ? expressionOf(one.value) : undefined,
    );
    if (isSet ? text === other && text !== undefined : now?.state !== "known") return [];
    return [[name, isSet ? text : undefined] as const];
  });
  const written = values.flatMap(([name, text]) =>
    text === undefined ? [] : [[name, text] as const],
  );
  if (written.length < values.length || written.length === 0) return undefined;
  return { kind: "assign", values: Object.fromEntries<string>(written) };
}

/** The properties that make a difference, with what has them. */
function valuesOf(
  { cause, before, after }: Draft,
  row: Row,
): readonly [names: readonly string[], before: Holder, after: Holder] | undefined {
  const [old, now] = [before ?? row.before, after ?? row.after];
  if (!old || !now) return undefined;
  if (cause === "software") return [[...SOFTWARE], old, now];
  const isValue = typeof cause === "object" && cause.kind === "property" && cause.name !== FOLDER;
  return isValue ? [[cause.name], old, now] : undefined;
}

/** The edit that takes a difference back for this instance, and leaves its type as it is. */
export function undoAlone(draft: Draft, row: Row): Undo | undefined {
  const values = valuesOf(draft, row);
  return values && assigned(...values);
}

function propertyUndo(
  name: string,
  before: PropertyValue | undefined,
  after: PropertyValue | undefined,
): Undo | undefined {
  if (before?.state === "unavailable") return undefined;
  const isDefault = after?.state === "known" && after.origin === "default";
  const old =
    before?.state === "known" && (isWritten(before) || isDefault) ? before.value : undefined;
  if (name === FOLDER) {
    const path = old ? textsOf(old) : [];
    return path && { kind: "folder", path };
  }
  const value = old && wantedOf(old);
  if (old && value === undefined) return undefined;
  // Another property gives it, so the text has nothing to take away.
  if (!old && after && !isWritten(after)) return undefined;
  if (name !== "reset") return { kind: "property", property: name, value };
  return value === undefined || typeof value === "bigint" ? { kind: "reset", value } : undefined;
}

/** The place and the width of an instance have their own notation. */
const PLACED = new Set(["fieldwidth"]);
/** The new text can have another default for them. */
const ALWAYS = new Set(["sw", "hw"]);

function propertiesOf(instance: FieldInstance | RegInstance) {
  const written = Object.entries(instance.properties).flatMap(([name, property]) => {
    const isNeeded = isWritten(property) || ALWAYS.has(name);
    if (PLACED.has(name) || !isNeeded || property.state !== "known") return [];
    return [[name, expressionOf(property.value)] as const];
  });
  const isUnknown = Object.values(instance.properties).some(({ state }) => state === "unavailable");
  const texts = written.flatMap(([name, text]) =>
    text === undefined ? [] : [[name, text] as const],
  );
  return isUnknown || texts.length < written.length ? undefined : Object.fromEntries<string>(texts);
}

function fieldSpec(field: FieldInstance, side: Side): ComponentSpec | undefined {
  const properties = propertiesOf(field);
  if (!properties || field.interruptType || field.dimensions.length > 0) return undefined;
  const range = { msb: String(field.msb), lsb: String(field.lsb) };
  return { kind: "field", instance: side.written(field), range, properties };
}

/** An array, an alias, and an external register say more than a new component can. */
function registerSpec(register: Component, side: Side): ComponentSpec | undefined {
  if (register.kind !== "reg" || register.dimensions.length > 0) return undefined;
  if (register.external || register.aliasTarget !== undefined) return undefined;
  const properties = propertiesOf(register);
  const fields = register.children.filter(isField).map((field) => fieldSpec(field, side));
  const children = fields.filter((field) => field !== undefined);
  if (!properties || children.length < register.children.length) return undefined;
  const around = side.around(side.node(register))?.address ?? 0n;
  const address = hexOf(register.address - around);
  return { kind: "reg", instance: side.written(register), address, properties, children };
}

function restored({ before }: Draft, row: Row, side: Side): Undo | undefined {
  if (before) {
    const component = fieldSpec(before, side);
    return component && { kind: "restore", component };
  }
  const component = row.before && registerSpec(row.before, side);
  return component && { kind: "restore", component };
}

/** The address inside what is around the register now. */
function addressUndo(address: bigint, { after }: Row, side: Side): Undo | undefined {
  const node = side.node(after);
  const offset = address - (side.around(node)?.address ?? 0n);
  return node < 0 || offset < 0n ? undefined : { kind: "offset", offset };
}

function valueUndo(
  difference: Difference,
  { before, after }: Draft,
  row: Row,
  sides: { readonly before: Side; readonly after: Side },
): Undo | undefined {
  const [old, now] = [before ?? row.before, after ?? row.after];
  if (!old || !now) return undefined;
  if (difference.kind === "property") {
    return propertyUndo(difference.name, difference.before, difference.after);
  }
  if (difference.kind === "bits" || difference.kind === "resized") {
    return { kind: "bits", from: difference.after, to: difference.before };
  }
  if (difference.kind === "address") return addressUndo(difference.before, row, sides.after);
  return difference.kind === "name" ? { kind: "name", name: sides.before.written(old) } : undefined;
}

/** The edit that takes a difference back where the text has the value now, if there is one. */
export function undoOf(draft: Draft, row: Row, before: Side, after: Side): Undo | undefined {
  const { cause } = draft;
  const values = valuesOf(draft, row);
  if (cause === undefined || (values && wasAlone(...values))) return undefined;
  if (cause === "added") return { kind: "delete" };
  if (cause === "removed") return restored(draft, row, before);
  if (cause !== "software") return valueUndo(cause, draft, row, { before, after });
  if (!draft.before || !draft.after) return undefined;
  const [to, from] = [draft.before, draft.after].map((field) => codeOf(softwareIn(field)));
  return from !== undefined && to !== undefined ? { kind: "software", from, to } : undefined;
}
