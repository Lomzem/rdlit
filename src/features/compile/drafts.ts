import type {
  AddressableInstance,
  ComponentChange,
  Difference,
  FieldChange,
  FieldInstance,
  Impact,
  Instance,
  PropertyValue,
  RdlValue,
  ReferenceValue,
} from "@lomzem/rdl";
import { codeOf, softwareOf } from "./access.ts";
import { digitsOf } from "./columns.ts";
import { softwareIn } from "./instances.ts";
import { DISPLAY_NAME } from "./sheet.ts";

/** What a change does to software for the old map. The numbers are the values in the columns. */
export const SEVERITIES = ["ordinary", "breaking", "unknown"] as const;
export type Severity = (typeof SEVERITIES)[number];

/** What makes a difference. Only some of them have a way back. */
export type Cause = Difference | "software" | "added" | "removed";

export interface Draft {
  readonly label: string;
  readonly severity: Severity;
  readonly old: string;
  readonly now: string;
  readonly before?: FieldInstance;
  readonly after?: FieldInstance;
  readonly cause?: Cause;
}

/** What a change of the text would have to change, in the words of `Sheet.sharedBy`. */
export function propertyIn({ cause }: Draft) {
  if (typeof cause !== "object") return cause === "software" ? "sw" : "";
  if (cause.kind === "property") return cause.name === "name" ? DISPLAY_NAME : cause.name;
  return cause.kind === "resized" ? "bits" : cause.kind;
}

export type Component = Exclude<Instance, FieldInstance>;

export interface Row {
  readonly before?: Component;
  readonly after?: Component;
  readonly drafts: readonly Draft[];
}

type Lone = Extract<
  ComponentChange | FieldChange,
  { status: "added" | "removed" | "undetermined" }
>;

export const UNSET = "—";
const UNKNOWN = "?";

function severityOf(impact: Impact): Severity {
  return impact === "breaking" || impact === "unknown" ? impact : "ordinary";
}

export function addressText(address: bigint) {
  const digits = digitsOf(address);
  return `0x${digits.slice(0, -4)}_${digits.slice(-4)}`;
}

export function hexText(value: bigint) {
  return `0x${value.toString(16).toUpperCase()}`;
}

function bitsText({ msb, lsb }: { readonly msb: number; readonly lsb: number }) {
  return msb === lsb ? `${msb}` : `${msb}:${lsb}`;
}

function referenceText({ path, property }: ReferenceValue, isShort: boolean) {
  const names = path.map(
    ({ name, indices = [] }) => name + indices.map((index) => `[${index}]`).join(""),
  );
  const text = isShort ? (names.at(-1) ?? "") : names.join(".");
  return property === undefined ? text : `${text}->${property}`;
}

/** A short text leaves out what the user seldom needs to tell two values apart. */
function valueText(value: RdlValue, isShort: boolean): string {
  if (value.kind === "boolean") return `${value.value}`;
  if (value.kind === "string") return value.value;
  if (value.kind === "integer") return hexText(value.value);
  if (value.kind === "enum") {
    return isShort ? value.memberName : `${value.enumName}::${value.memberName}`;
  }
  if (value.kind === "enumType") return value.name;
  if (value.kind === "reference") return referenceText(value, isShort);
  if (value.kind === "array") {
    return value.elements.map((element) => valueText(element, isShort)).join(" / ");
  }
  return Object.entries(value.fields)
    .map(([name, field]) => `${name}: ${valueText(field, isShort)}`)
    .join(", ");
}

function propertyText(property: PropertyValue | undefined, isShort: boolean) {
  if (property?.state === "unavailable") return UNKNOWN;
  return property?.state === "known" ? valueText(property.value, isShort) : UNSET;
}

function propertyTexts(before: PropertyValue | undefined, after: PropertyValue | undefined) {
  const [old, now] = [propertyText(before, true), propertyText(after, true)];
  return old === now
    ? { old: propertyText(before, false), now: propertyText(after, false) }
    : { old, now };
}

const PROPERTY_LABELS: Readonly<Record<string, string>> = {
  doc_group: "Folder",
  sw: "SW",
  hw: "HW",
  reset: "Reset",
  encode: "Enum",
  name: "Display name",
  desc: "Description",
};

export const LABELS: Readonly<Record<Exclude<Difference["kind"], "property">, string>> = {
  name: "Identifier",
  parent: "Parent",
  address: "Address",
  memEntries: "Entries",
  stride: "Stride",
  dimensions: "Array",
  bits: "Bits",
  resized: "Bits",
  regWidth: "Width",
  accessWidth: "Access width",
  memWidth: "Width",
  signalWidth: "Width",
  external: "External",
  virtual: "Virtual",
  aliasTarget: "Alias",
  interruptType: "Interrupt",
  enumMember: "Enum",
};

/** The same for what is only in one of the maps. */
export const LONE = { added: "Added", removed: "Removed" } as const;

type PlainDifference = Exclude<Difference, { kind: "property" }>;

/** The text of one side of a difference that is not in a property. */
function sideText(
  { kind }: Pick<PlainDifference, "kind">,
  value: PlainDifference["before" | "after"],
) {
  if (value === undefined || value === "") return UNSET;
  if (typeof value === "bigint") {
    if (kind === "address") return addressText(value);
    return kind === "stride" ? hexText(value) : `${value}`;
  }
  if (typeof value !== "object") return `${value}`;
  if ("msb" in value) return bitsText(value);
  if ("name" in value) return `${value.name} = ${hexText(value.value)}`;
  return value.map((size) => `[${size}]`).join("") || UNSET;
}

function draftOf(difference: Difference): Draft {
  const severity = severityOf(difference.impact);
  if (difference.kind === "property") {
    const { name, before, after } = difference;
    const label = PROPERTY_LABELS[name] ?? name;
    return { label, severity, ...propertyTexts(before, after), cause: difference };
  }
  const [old = UNSET, now = UNSET] = [difference.before, difference.after].map((value) =>
    sideText(difference, value),
  );
  return { label: LABELS[difference.kind], severity, old, now, cause: difference };
}

export const SOFTWARE = new Set(["sw", "onread", "onwrite", "rclr", "rset", "woclr", "woset"]);

/** The access code, if it tells all that the text says about the software side. */
function codeIn(field: FieldInstance) {
  const isAvailable = [...SOFTWARE].every(
    (name) => field.properties[name]?.state !== "unavailable",
  );
  const software = softwareIn(field);
  const code = codeOf(software);
  const told = softwareOf(code);
  const isTold =
    told.sw === software.sw && told.onread === software.onread && told.onwrite === software.onwrite;
  return isAvailable && isTold ? code : undefined;
}

export function strictest(severities: readonly Severity[]): Severity {
  if (severities.includes("breaking")) return "breaking";
  return severities.includes("unknown") ? "unknown" : "ordinary";
}

function isSoftware(difference: Difference) {
  return difference.kind === "property" && SOFTWARE.has(difference.name);
}

/** The map shows several properties as one access code, so a change of them is one difference. */
function joinSoftware(
  differences: readonly Difference[],
  before: FieldInstance,
  after: FieldInstance,
) {
  const [old, now] = [codeIn(before), codeIn(after)];
  const joined = differences.filter(isSoftware);
  if (joined.length === 0 || old === undefined || now === undefined || old === now) {
    return differences.map(draftOf);
  }
  const severity = strictest(joined.map(({ impact }) => severityOf(impact)));
  return differences.flatMap((difference): readonly Draft[] => {
    if (!isSoftware(difference)) return [draftOf(difference)];
    return difference === joined[0] ? [{ label: "SW", severity, old, now, cause: "software" }] : [];
  });
}

/** What exists only in one of the maps. An incomplete map can have it without showing it. */
function loneDraft({ status, impact }: Lone, text: string): Draft {
  const severity = severityOf(impact);
  if (status === "added") {
    return { label: LONE.added, severity, old: UNSET, now: text, cause: status };
  }
  if (status === "removed") {
    return { label: LONE.removed, severity, old: text, now: UNSET, cause: status };
  }
  return { label: UNKNOWN, severity, old: UNKNOWN, now: UNKNOWN };
}

function fieldDrafts(change: FieldChange): readonly Draft[] {
  const { before, after } = change;
  const drafts =
    change.status === "changed"
      ? joinSoftware(
          change.differences.filter((difference) => !isLineBreakOnly(difference)),
          change.before,
          change.after,
        )
      : [loneDraft(change, `[${bitsText(change.before ?? change.after)}]`)];
  return drafts.map((draft) => ({ ...draft, before, after }));
}

export function isAddressable(instance: Instance): instance is AddressableInstance {
  return "address" in instance;
}

function placeText(instance: Component) {
  return isAddressable(instance) ? addressText(instance.address) : instance.name;
}

/** A checkout or a paste can turn CRLF into LF, which changes no text for a reader. */
function isLineBreakOnly(difference: Difference) {
  if (difference.kind !== "property") return false;
  const [old, now] = [difference.before, difference.after].map((property) =>
    property?.state === "known" && property.value.kind === "string"
      ? property.value.value.replaceAll("\r\n", "\n")
      : undefined,
  );
  return old !== undefined && old === now;
}

/** The library groups what only moved. Here, each member is a change of its own. */
function rowOf(change: Exclude<ComponentChange, { status: "shifted" }>): Row {
  const { before, after } = change;
  if (change.status !== "changed") {
    return { before, after, drafts: [loneDraft(change, placeText(change.before ?? change.after))] };
  }
  const own = change.differences.filter((difference) => !isLineBreakOnly(difference));
  const drafts = [...own.map(draftOf), ...change.fields.flatMap(fieldDrafts)];
  return { before, after, drafts };
}

export function rowsOf(change: ComponentChange): readonly Row[] {
  if (change.status !== "shifted") return [rowOf(change)];
  return change.members.map(({ before, after }) => {
    const [old, now] = [before.address, after.address];
    const moved = { kind: "address", before: old, after: now, impact: "breaking" } as const;
    return { before, after, drafts: [draftOf(moved)] };
  });
}
