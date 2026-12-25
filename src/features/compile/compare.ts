import {
  compareMaps,
  type AddressableInstance,
  type ComponentChange,
  type Difference,
  type FieldChange,
  type FieldInstance,
  type Impact,
  type Instance,
  type PropertyValue,
  type RdlValue,
  type ReferenceValue,
  type RegisterMap,
} from "@lomzem/rdl";
import { codeOf, softwareOf } from "./access.ts";
import { digitsOf, type Columns } from "./columns.ts";
import { softwareIn, type Node } from "./instances.ts";
import type { Packed } from "./pack.ts";
import { Sheet } from "./sheet.ts";
import { Strings } from "./strings.ts";

/** What a change does to software for the old map. The numbers are the values in the columns. */
export const SEVERITIES = ["ordinary", "breaking", "unknown"] as const;
export type Severity = (typeof SEVERITIES)[number];

/**
 * What differs between two maps, in buffers like those of a map. A row is a register or a container
 * with the differences from `rowStart[n]` to `rowStart[n + 1]`. The rows with a breaking difference
 * come first, and then all others, each part in the order of the addresses.
 */
export interface ComparisonColumns {
  readonly strings: string;
  readonly stringEnds: Uint32Array;
  /** Whether both maps are complete. Else more can differ than the rows tell. */
  readonly isWhole: boolean;
  /** Places in the columns of the two maps, or -1. */
  readonly rowBefore: Int32Array;
  readonly rowAfter: Int32Array;
  /** The name, after the names of the containers around it that have a row in the map. */
  readonly rowTitleId: Uint32Array;
  readonly rowStart: Uint32Array;
  readonly labelId: Uint32Array;
  readonly severity: Uint8Array;
  readonly oldId: Uint32Array;
  readonly nowId: Uint32Array;
  /** The places of the field in the register of each map, or -1 for what belongs to no field. */
  readonly fieldBefore: Int32Array;
  readonly fieldAfter: Int32Array;
}

interface Draft {
  readonly label: string;
  readonly severity: Severity;
  readonly old: string;
  readonly now: string;
  readonly before?: FieldInstance;
  readonly after?: FieldInstance;
}

type Component = Exclude<Instance, FieldInstance>;

interface Row {
  readonly before?: Component;
  readonly after?: Component;
  readonly drafts: readonly Draft[];
}

type Lone = Extract<
  ComponentChange | FieldChange,
  { status: "added" | "removed" | "undetermined" }
>;

const UNSET = "—";
const UNKNOWN = "?";

function severityOf(impact: Impact): Severity {
  return impact === "breaking" || impact === "unknown" ? impact : "ordinary";
}

function addressText(address: bigint) {
  const digits = digitsOf(address);
  return `0x${digits.slice(0, -4)}_${digits.slice(-4)}`;
}

function hexText(value: bigint) {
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
  name: "Title",
  desc: "Description",
};

const LABELS: Readonly<Record<Exclude<Difference["kind"], "property">, string>> = {
  name: "Name",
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
    return { label: PROPERTY_LABELS[name] ?? name, severity, ...propertyTexts(before, after) };
  }
  const [old = UNSET, now = UNSET] = [difference.before, difference.after].map((value) =>
    sideText(difference, value),
  );
  return { label: LABELS[difference.kind], severity, old, now };
}

const SOFTWARE = new Set(["sw", "onread", "onwrite", "rclr", "rset", "woclr", "woset"]);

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

function strictest(severities: readonly Severity[]): Severity {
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
  return differences.flatMap((difference) => {
    if (!isSoftware(difference)) return [draftOf(difference)];
    return difference === joined[0] ? [{ label: "SW", severity, old, now }] : [];
  });
}

/** What exists only in one of the maps. An incomplete map can have it without showing it. */
function loneDraft({ status, impact }: Lone, text: string): Draft {
  const severity = severityOf(impact);
  if (status === "added") return { label: "Added", severity, old: UNSET, now: text };
  if (status === "removed") return { label: "Removed", severity, old: text, now: UNSET };
  return { label: UNKNOWN, severity, old: UNKNOWN, now: UNKNOWN };
}

function fieldDrafts(change: FieldChange): readonly Draft[] {
  const { before, after } = change;
  const drafts =
    change.status === "changed"
      ? joinSoftware(change.differences, change.before, change.after)
      : [loneDraft(change, bitsText(change.before ?? change.after))];
  return drafts.map((draft) => ({ ...draft, before, after }));
}

function isAddressable(instance: Instance): instance is AddressableInstance {
  return "address" in instance;
}

function placeText(instance: Component) {
  return isAddressable(instance) ? addressText(instance.address) : instance.name;
}

/** The library groups what only moved. Here, each member is a change of its own. */
function rowOf(change: Exclude<ComponentChange, { status: "shifted" }>): Row {
  const { before, after } = change;
  if (change.status !== "changed") {
    return { before, after, drafts: [loneDraft(change, placeText(change.before ?? change.after))] };
  }
  const drafts = [...change.differences.map(draftOf), ...change.fields.flatMap(fieldDrafts)];
  return { before, after, drafts };
}

function rowsOf(change: ComponentChange): readonly Row[] {
  if (change.status !== "shifted") return [rowOf(change)];
  return change.members.map(({ before, after }) => {
    const [old, now] = [addressText(before.address), addressText(after.address)];
    return { before, after, drafts: [{ label: LABELS.address, severity: "breaking", old, now }] };
  });
}

function isStrange({ shiftedNode, notes, strideShift }: Columns) {
  return shiftedNode.length > 0 || notes.length > 0 || strideShift.some((shift) => shift !== 0n);
}

/**
 * One of the two maps, with ways from an instance to its place in the columns. The page takes the
 * columns away, so this keeps what a comparison needs of them.
 */
export class Side {
  readonly map: RegisterMap;
  readonly nodes: readonly Node[];
  /** The whole map, if `systemrdl-compiler` has parts of it in another way. */
  readonly #strange: Sheet | undefined;
  readonly #fields: readonly FieldInstance[];
  readonly #parent: Int32Array;
  readonly #end: Int32Array;
  readonly #flat: Int32Array;
  readonly #fieldStart: Int32Array;
  #places: ReadonlyMap<Instance, number> | undefined;

  constructor({ map, nodes, fields, columns, packing }: Packed) {
    this.map = map;
    this.nodes = nodes;
    this.#fields = fields;
    this.#parent = packing.nodes.get("parent");
    this.#end = packing.nodes.get("end");
    this.#flat = packing.nodes.get("flat");
    this.#fieldStart = packing.nodes.get("fieldStart");
    this.#strange = isStrange(columns) ? new Sheet(structuredClone(columns)) : undefined;
  }

  node(instance: Instance | undefined) {
    this.#places ??= new Map(this.nodes.map((node, index) => [node, index]));
    return instance ? (this.#places.get(instance) ?? -1) : -1;
  }

  field(instance: FieldInstance | undefined, node: number) {
    if (!instance || node < 0) return -1;
    const fields = this.#fields.slice(this.#fieldStart[node], this.#fieldStart[node + 1]);
    return fields.indexOf(instance);
  }

  get isStrange() {
    return this.#strange !== undefined;
  }

  /** How far `systemrdl-compiler` moves a node beside what a row around it tells. */
  #shift(node: number) {
    let around = this.#parent[node] ?? -1;
    while (around >= 0 && this.isSplit(around)) around = this.#parent[around] ?? -1;
    const sheet = this.#strange;
    return sheet ? sheet.addressShift(node) - (around < 0 ? 0n : sheet.addressShift(around)) : 0n;
  }

  /** What `systemrdl-compiler` makes of a node. */
  facts(node: number) {
    const { address = 0n, stride, size = 0n } = this.nodes[node] ?? {};
    const strideShift = this.#strange?.strideShift(node) ?? 0n;
    return {
      shift: this.#shift(node),
      address: addressText(address + (this.#strange?.addressShift(node) ?? 0n)),
      strideShift,
      stride: `+= ${hexText((stride ?? size) + strideShift)}`,
      notes: this.#strange?.notes(node).join(", ") ?? "",
    };
  }

  around(node: number): Node | undefined {
    return this.nodes[this.#parent[node] ?? -1];
  }

  /** The name of a node after the names of the containers around it that have a row. */
  title(node: number) {
    let title = this.nodes[node]?.name ?? "";
    for (let around = this.#parent[node] ?? -1; around >= 0; around = this.#parent[around] ?? -1) {
      if (!this.isSplit(around)) title = `${this.nodes[around]?.name}.${title}`;
    }
    return title;
  }

  /** Whether the map has rows for the registers in it, but none for the container. */
  isSplit(node: number) {
    return this.#flat[node] === 1 && (this.#end[node] ?? 0) > node + 1;
  }
}

/** A container that moved, came or went stands for all in it that did the same. */
class Containers {
  readonly #before: Side;
  readonly #after: Side;
  readonly #moved = new Map<Instance, bigint>();
  readonly #lone = new Set<Instance>();

  constructor(rows: readonly Row[], before: Side, after: Side) {
    this.#before = before;
    this.#after = after;
    for (const row of rows) this.#add(row);
  }

  #add({ before, after }: Row) {
    if (before && after) {
      if (!isAddressable(before) || !isAddressable(after)) return;
      if (before.address !== after.address) this.#moved.set(after, after.address - before.address);
      return;
    }
    const lone = before ?? after;
    if (lone) this.#lone.add(lone);
  }

  /** Without what the container of the row tells, or what the rows in this container tell. */
  told({ before, after, drafts }: Row): readonly Draft[] {
    if (before && after) {
      const [node, own] = [this.#after.node(after), this.#moved.get(after)];
      const around = this.#after.around(node);
      const isTold =
        around !== undefined &&
        !this.#after.isSplit(this.#after.node(around)) &&
        this.#moved.get(around) === own;
      const isFromElsewhere = drafts.some(({ label }) => label === LABELS.parent);
      return (isTold && !isFromElsewhere) || this.#after.isSplit(node)
        ? drafts.filter(({ label }) => label !== LABELS.address)
        : drafts;
    }
    const lone = before ?? after;
    if (!lone) return [];
    const side = before ? this.#before : this.#after;
    const node = side.node(lone);
    if (side.isSplit(node)) return [];
    const around = side.around(node);
    const isTold = around && this.#lone.has(around) && !side.isSplit(side.node(around));
    return isTold ? [] : drafts;
  }
}

/** What `systemrdl-compiler` makes of a node, if the library does not tell the same difference. */
function strangeDrafts(
  one: ReturnType<Side["facts"]>,
  other: ReturnType<Side["facts"]>,
): readonly Draft[] {
  const pairs = [
    ...(one.shift === other.shift ? [] : [[one.address, other.address] as const]),
    ...(one.strideShift === other.strideShift ? [] : [[one.stride, other.stride] as const]),
    ...(one.notes === other.notes ? [] : [[one.notes || UNSET, other.notes || UNSET] as const]),
  ];
  return pairs.map(([old, now]) => ({ label: "≠", severity: "unknown", old, now }));
}

/** Both compilers can agree on the new text and not on the old one, which is a difference too. */
function addStrange(rows: readonly Row[], before: Side, after: Side): readonly Row[] {
  if (!before.isStrange && !after.isStrange) return rows;
  const partners = new Map(rows.map((row) => [row.after, row.before]));
  const byPath = new Map(before.nodes.map((node) => [node.path, node]));
  const added = new Map<Instance, Row>();
  for (const [index, node] of after.nodes.entries()) {
    const partner = partners.has(node) ? partners.get(node) : byPath.get(node.path);
    const from = before.node(partner);
    if (!partner || from < 0 || after.isSplit(index)) continue;
    const drafts = strangeDrafts(before.facts(from), after.facts(index));
    if (drafts.length > 0) added.set(node, { before: partner, after: node, drafts });
  }
  const joined = rows.map((row) => {
    const more = row.after && added.get(row.after);
    if (!more || !row.after) return row;
    added.delete(row.after);
    return { ...row, drafts: [...row.drafts, ...more.drafts] };
  });
  return [...joined, ...added.values()];
}

function addressOf({ before, after }: Row) {
  const instance = after ?? before;
  return instance && isAddressable(instance) ? instance.address : -1n;
}

const RANK: Readonly<Record<Severity, number>> = { breaking: 0, unknown: 1, ordinary: 1 };

function byRank<T>(items: readonly T[], severityIn: (item: T) => Severity) {
  return items.toSorted((a, b) => RANK[severityIn(a)] - RANK[severityIn(b)]);
}

function rowSeverity({ drafts }: Row) {
  return strictest(drafts.map(({ severity }) => severity));
}

function sorted(rows: readonly Row[]) {
  const placed = rows
    .map((row) => ({ ...row, drafts: byRank(row.drafts, ({ severity }) => severity) }))
    .toSorted((a, b) => {
      const [one, other] = [addressOf(a), addressOf(b)];
      if (one === other) return 0;
      return one < other ? -1 : 1;
    });
  return byRank(placed, rowSeverity);
}

function titleOf(row: Row, before: Side, after: Side) {
  const [side, instance] = row.after ? [after, row.after] : [before, row.before];
  const node = side.node(instance);
  return node < 0 ? (instance?.name ?? "") : side.title(node);
}

/** What the user sees as the difference between two maps. */
export function compare(before: Side, after: Side): ComparisonColumns {
  const { changes, unlisted } = compareMaps(before.map, after.map);
  const all = changes.flatMap(rowsOf);
  const containers = new Containers(all, before, after);
  const told = all.map((row) => ({ ...row, drafts: containers.told(row) }));
  const rows = sorted(addStrange(told, before, after).filter(({ drafts }) => drafts.length > 0));
  const drafts = rows.flatMap((row) => {
    const [from, to] = [before.node(row.before), after.node(row.after)];
    return row.drafts.map((draft) => ({
      ...draft,
      from: before.field(draft.before, from),
      to: after.field(draft.after, to),
    }));
  });
  const strings = new Strings();
  const place = (text: string) => strings.place(text);
  let end = 0;
  const columns = {
    isWhole: unlisted === "unchanged",
    rowBefore: Int32Array.from(rows, (row) => before.node(row.before)),
    rowAfter: Int32Array.from(rows, (row) => after.node(row.after)),
    rowTitleId: Uint32Array.from(rows, (row) => place(titleOf(row, before, after))),
    rowStart: Uint32Array.from([0, ...rows.map((row) => (end += row.drafts.length))]),
    labelId: Uint32Array.from(drafts, ({ label }) => place(label)),
    severity: Uint8Array.from(drafts, ({ severity }) => SEVERITIES.indexOf(severity)),
    oldId: Uint32Array.from(drafts, ({ old }) => place(old)),
    nowId: Uint32Array.from(drafts, ({ now }) => place(now)),
    fieldBefore: Int32Array.from(drafts, ({ from }) => from),
    fieldAfter: Int32Array.from(drafts, ({ to }) => to),
  };
  return { ...columns, ...strings.finish() };
}
