import type {
  Analysis,
  Diagnostic,
  FieldInstance,
  Instance,
  Project,
  RegisterMap,
  SymbolReference,
  ToolPlace,
} from "@lomzem/rdl";
import { accessOf, ACCESSES, codeOf } from "./access.ts";
import { BREAK, digitsOf, KINDS, packed, type Columns } from "./columns.ts";
import { assignedNames } from "./deletions.ts";
import { notesOf } from "./differences.ts";
import { enumsIn, type DeclaredEnum } from "./enum-scope.ts";
import { EnumNames, enumUsesOf, sizedEnums } from "./enum-uses.ts";
import { hintsOf } from "./hints.ts";
import { FITS, levelOf, PLACED, stepOf } from "./layout.ts";
import {
  declarationOf,
  dimensionsOf,
  EDITED,
  FIELD_SETTINGS,
  groupOf,
  hasGroup,
  isField,
  isFromMsb,
  isNode,
  isSet,
  known,
  memberOf,
  namedType,
  NODE_SETTINGS,
  ownOf,
  resetSourceOf,
  settingsOf,
  softwareIn,
  type Node,
  type PlacedMap,
} from "./instances.ts";
import { withoutComments } from "./strings.ts";
import { withUnseen } from "./unseen.ts";
import { newWidths } from "./new-width.ts";
import { cutBetween, isKept, Rows, Table, type Cut, type Gap } from "./table.ts";
import { Vocabulary } from "./vocabulary.ts";
import { countIn, searchOf, shiftsOf, spansOf } from "./whole.ts";

const SPANS = ["from", "to", "typeFrom", "typeTo", "placeFrom", "placeTo"] as const;

const NODE_COLUMNS = [
  "kind",
  "parent",
  "end",
  "nameId",
  "count",
  "dimensionsId",
  "width",
  "msb0",
  "folderId",
  "flat",
  "fieldStart",
  "settingsId",
  "ownId",
  "typeNameId",
  "level",
  "isStrided",
  "unit",
  "fit",
  "alignment",
  "nameEnd",
  "folderEnd",
  "digitsEnd",
  ...SPANS,
] as const;

const FIELD_COLUMNS = [
  "nameId",
  "msb",
  "lsb",
  "access",
  "softwareId",
  "hardwareId",
  "resetId",
  "settingsId",
  "ownId",
  "typeNameId",
  "resetSourceId",
  "enumeration",
  "isRanged",
  ...SPANS,
] as const;

type NodeColumn = (typeof NODE_COLUMNS)[number];
type FieldColumn = (typeof FIELD_COLUMNS)[number];

interface Around {
  readonly parent: number;
  readonly path: readonly string[];
  /** The array sizes and the stride of the containers that have no row. */
  readonly dimensions: string;
  readonly stride: bigint | undefined;
  /** Whether the address map around it counts bits from the most significant one. */
  readonly msb0: boolean;
  /** The name of the top address map. */
  readonly top: string;
  readonly allocation: Allocation;
}

/** How a container finds places for what has none in the text. */
interface Allocation {
  readonly mode: string | undefined;
  readonly alignment: number;
  /** All start at the same address, because each belongs to a bus of its own. */
  readonly isBridge: boolean;
}

const SIZES = ["address", "stride", "bytes"] as const;
/** The columns with numbers of more than 32 bits. */
type Sizes = Readonly<Record<(typeof SIZES)[number], BigUint64Array>>;

/** The rows of some statements, with everything that belongs to a statement alone. */
interface Piece {
  readonly nodes: Table<NodeColumn>;
  readonly fields: Table<FieldColumn>;
  readonly sizes: Sizes;
  /** The words that find a register: name, folder, address and fields. Empty for a container. */
  readonly searches: readonly string[];
  /** What stands behind each row. */
  readonly nodeInstances: readonly Node[];
  readonly fieldInstances: readonly FieldInstance[];
}

function spansIn(map: PlacedMap, instance: Instance) {
  const { own, type } = declarationOf(map, instance);
  const place = map.source(instance)?.range;
  return {
    from: own[0],
    to: own[1],
    typeFrom: type[0],
    typeTo: type[1],
    placeFrom: place?.start ?? -1,
    placeTo: place?.end ?? -1,
  };
}

const RANGE = /^[^[=]*\[[^\]]*:/u;

/** The property of a container is also for the ones inside it, up to the next address map. */
function allocationIn(node: Node, around: Allocation | undefined): Allocation {
  const isMap = node.kind === "addrmap";
  const own = known(node, "alignment");
  const least = isMap ? undefined : around?.alignment;
  return {
    mode: isMap ? memberOf(node, "addressing") : around?.mode,
    alignment: own?.kind === "integer" ? Number(own.value) : (least ?? 1),
    isBridge: isSet(node, "bridge"),
  };
}

function countOf(node: Node) {
  return node.dimensions.reduce((product, size) => product * Number(size), 1);
}

/** The bytes from its start to the end of its last element. */
function spanOf(node: Node) {
  return (node.stride ?? node.size) * BigInt(countOf(node) - 1) + node.size;
}

function widthOf(node: Node) {
  if (node.kind === "reg") return node.regWidth;
  return node.kind === "mem" ? Number((node.size * 8n) / node.memEntries) : 0;
}

class Packer {
  readonly #map: PlacedMap;
  readonly #text: string;
  readonly #words: Vocabulary;
  readonly #nodes = new Rows(NODE_COLUMNS);
  readonly #fields = new Rows(FIELD_COLUMNS);
  readonly #sizes: Record<(typeof SIZES)[number], bigint[]> = {
    address: [],
    stride: [],
    bytes: [],
  };
  readonly #searches: string[] = [];
  readonly #nodeInstances: Node[] = [];
  readonly #fieldInstances: FieldInstance[] = [];

  constructor(map: PlacedMap, text: string, words: Vocabulary) {
    this.#map = map;
    this.#text = text;
    this.#words = words;
  }

  /** What the source says about the place of a node, and the rule for what it leaves out. */
  #placeOf(node: Node, { mode, alignment, isBridge }: Allocation) {
    const range = this.#map.source(node)?.range;
    const place = range ? withoutComments(this.#text.slice(range.start, range.end)) : "";
    const isCompact = mode === "compact";
    const access = isCompact && node.kind === "reg" ? node.accessWidth / 8 : 1;
    const size = mode === "fullalign" && node.dimensions.length > 0 ? "span" : "size";
    const unit = Math.max(alignment, access, Number(node.alignment ?? 1n));
    const fit = isCompact ? "unit" : size;
    const step = () => stepOf({ unit: BigInt(unit), fit }, { size: node.size, span: spanOf(node) });
    return {
      level: isBridge || node.explicitAddress ? PLACED : levelOf(step()),
      // A distance from a macro is not in the text, but it shows if the elements leave a gap.
      isStrided: Number(place.includes("+=") || (node.stride ?? node.size) !== node.size),
      unit,
      fit: FITS.indexOf(fit),
    };
  }

  /** `A[4]` tells only the width. */
  #isRanged(field: FieldInstance) {
    const place = this.#map.source(field)?.range;
    return place !== undefined && RANGE.test(this.#text.slice(place.start, place.end));
  }

  add(node: Node, around: Around) {
    const { kind, name, address, children } = node;
    const isRegister = kind === "reg";
    const flat = !isRegister && hasGroup(node);
    const { path } = around;
    const folder = groupOf(node) ?? (path.length > 0 ? path.join(" / ") : around.top);
    const dimensions = around.dimensions + dimensionsOf(node);
    const stride = node.stride ?? around.stride;
    const msb0 = isFromMsb(node, around.msb0);
    const first = msb0 ? 1 : -1;
    const fields = isRegister
      ? children.filter(isField).toSorted((a, b) => first * (a.msb - b.msb))
      : [];
    const allocation = allocationIn(node, around.allocation);
    const words = this.#words;
    const found = isRegister
      ? [packed(name), packed(folder), digitsOf(address).toLowerCase()].map((part) => part + BREAK)
      : [];
    const [nameEnd = 0, folderEnd = 0, digitsEnd = 0] = found.map(({ length }) => length);

    const index = this.#nodes.add({
      ...spansIn(this.#map, node),
      kind: KINDS.indexOf(kind),
      parent: around.parent,
      end: this.#nodes.length + 1,
      nameId: words.text(name),
      count: countOf(node),
      // A container names its own elements, and a register all the elements around it.
      dimensionsId: words.text(isRegister ? dimensions : dimensionsOf(node)),
      width: widthOf(node),
      msb0: Number(msb0),
      folderId: words.text(folder),
      flat: Number(flat),
      fieldStart: this.#fields.length,
      settingsId: words.text(settingsOf(node, NODE_SETTINGS)),
      ownId: words.text(ownOf(this.#map, node, NODE_SETTINGS)),
      typeNameId: words.text(namedType(node)),
      ...this.#placeOf(node, around.allocation),
      alignment: allocation.alignment,
      nameEnd,
      folderEnd: nameEnd + folderEnd,
      digitsEnd: nameEnd + folderEnd + digitsEnd,
    });
    this.#nodeInstances.push(node);
    this.#sizes.address.push(BigInt.asUintN(64, address));
    this.#sizes.stride.push(BigInt.asUintN(64, stride ?? node.size));
    this.#sizes.bytes.push(BigInt.asUintN(64, node.size));
    const names = fields.map((field) => packed(field.name)).join(BREAK);
    this.#searches.push(isRegister ? `${found.join("")}${names}${BREAK}` : "");

    if (isRegister) {
      const highest = node.regWidth - 1;
      const fromLsb = (bit: number) => (msb0 ? Math.max(0, highest - bit) : bit);
      for (const field of fields) this.#addField(field, fromLsb);
      return;
    }
    const inner = {
      parent: index,
      path: [...path, name],
      dimensions: flat ? dimensions : "",
      stride: flat ? stride : undefined,
      msb0,
      top: around.top,
      allocation,
    };
    for (const child of children.filter(isNode)) this.add(child, inner);
    this.#nodes.set("end", index, this.#nodes.length);
  }

  #addField(field: FieldInstance, fromLsb: (bit: number) => number) {
    const words = this.#words;
    const code = codeOf(softwareIn(field));
    const encode = known(field, "encode");
    this.#fieldInstances.push(field);
    this.#fields.add({
      ...spansIn(this.#map, field),
      isRanged: Number(this.#isRanged(field)),
      nameId: words.text(field.name + dimensionsOf(field)),
      msb: fromLsb(field.msb),
      lsb: fromLsb(field.lsb),
      access: ACCESSES.indexOf(accessOf(code)),
      softwareId: words.text(code),
      hardwareId: words.text(memberOf(field, "hw") ?? "rw"),
      resetId: words.text(field.reset?.toString() ?? ""),
      settingsId: words.text(settingsOf(field, FIELD_SETTINGS)),
      ownId: words.text(ownOf(this.#map, field, EDITED)),
      typeNameId: words.text(namedType(field)),
      resetSourceId: words.text(resetSourceOf(field)),
      enumeration: encode?.kind === "enumType" ? words.enumeration(encode) : 0,
    });
  }

  finish(): Piece {
    return {
      nodes: this.#nodes.finish(),
      fields: this.#fields.finish(),
      sizes: sizesOf((name) => BigUint64Array.from(this.#sizes[name])),
      searches: this.#searches,
      nodeInstances: this.#nodeInstances,
      fieldInstances: this.#fieldInstances,
    };
  }
}

function sizesOf(columnOf: (name: (typeof SIZES)[number]) => BigUint64Array): Sizes {
  return { address: columnOf("address"), stride: columnOf("stride"), bytes: columnOf("bytes") };
}

/** What the statements of a map get from around them. */
interface Top {
  readonly around: Around;
  readonly statements: readonly Node[];
}

function topOf(root: Node): Top {
  const msb0 = isFromMsb(root, false);
  const allocation = allocationIn(root, undefined);
  const place = { parent: -1, path: [], dimensions: "", stride: undefined };
  const around = { ...place, msb0, top: "", allocation };
  return root.kind === "addrmap"
    ? { around: { ...around, top: root.name }, statements: root.children.filter(isNode) }
    : { around: { ...around, msb0: false }, statements: [root] };
}

/** A map in rows, so that the next one can keep those of the statements that did not change. */
interface Packing extends Piece {
  readonly text: string;
  readonly words: Vocabulary;
  /** How many words the last map had that took no rows from another one. */
  readonly firstSize: number;
  /** Nothing without exactly one root. */
  readonly top: Top | undefined;
}

function pieceOf(map: PlacedMap, text: string, words: Vocabulary, tops: readonly Top[]) {
  const packer = new Packer(map, text, words);
  for (const { around, statements } of tops) {
    for (const statement of statements) packer.add(statement, around);
  }
  return packer.finish();
}

function fieldAt({ nodes, fields }: Piece, node: number) {
  return nodes.get("fieldStart")[node] ?? fields.length;
}

function isKeptIn(rows: Table<(typeof SPANS)[number]>, cut: Cut, { start, end }: Gap) {
  const [from, to] = [rows.get("from"), rows.get("to")];
  const [typeFrom, typeTo] = [rows.get("typeFrom"), rows.get("typeTo")];
  for (let at = start; at < end; at += 1) {
    if (!isKept(cut, from[at] ?? 0, to[at] ?? 0)) return false;
    if (!isKept(cut, typeFrom[at] ?? 0, typeTo[at] ?? 0)) return false;
  }
  return true;
}

/** The rows of the statements that changed, and the new ones that take their place. */
function changedIn(old: Packing, before: readonly Node[], after: readonly Node[], cut: Cut) {
  const ends = old.nodes.get("end");
  const starts = [0];
  for (const _ of before) starts.push(ends[starts.at(-1) ?? 0] ?? old.nodes.length);
  const isSame = (one: number, other: number) => {
    const rows = { start: starts[one] ?? 0, end: starts[one + 1] ?? 0 };
    const fields = { start: fieldAt(old, rows.start), end: fieldAt(old, rows.end) };
    return (
      before[one] === after[other] &&
      isKeptIn(old.nodes, cut, rows) &&
      isKeptIn(old.fields, cut, fields)
    );
  };
  const most = Math.min(before.length, after.length);
  let first = 0;
  while (first < most && isSame(first, first)) first += 1;
  let last = 0;
  while (last < most - first && isSame(before.length - last - 1, after.length - last - 1)) {
    last += 1;
  }
  return {
    gap: { start: starts[first] ?? 0, end: starts[before.length - last] ?? 0 },
    statements: after.slice(first, after.length - last),
  };
}

function splicedSizes(old: BigUint64Array, { start, end }: Gap, own: BigUint64Array) {
  const joined = new BigUint64Array(old.length - (end - start) + own.length);
  joined.set(old.subarray(0, start));
  joined.set(own, start);
  joined.set(old.subarray(end), start + own.length);
  return joined;
}

function spliced<T>(old: readonly T[], { start, end }: Gap, own: readonly T[]) {
  return old.slice(0, start).concat(own, old.slice(end));
}

/** The words of a row name the places of assignments to it, which move without its statement. */
function withAssignments<Names extends string>(
  rows: Table<Names | "ownId">,
  words: Vocabulary,
  own: (row: number) => string,
) {
  const column = rows.get("ownId");
  if (!column.some((id) => words.at(id).includes("@"))) return rows;
  const next = column.map((id, row) => (words.at(id).includes("@") ? words.text(own(row)) : id));
  return rows.with("ownId", next);
}

const WASTE = 4096;

/** The rows of the next map with those of the last one, where the text and the instances allow. */
function repacked(old: Packing, map: RegisterMap, text: string, top: Top): Packing | undefined {
  const { words } = old;
  if (!old.top || words.size > 2 * old.firstSize + WASTE) return undefined;
  // The same rows mean something else inside another map.
  if (JSON.stringify(top.around) !== JSON.stringify(old.top.around)) return undefined;
  const cut = cutBetween(old.text, text);
  const { gap, statements } = changedIn(old, old.top.statements, top.statements, cut);
  const piece = pieceOf(map, text, words, [{ ...top, statements }]);
  const fieldGap = { start: fieldAt(old, gap.start), end: fieldAt(old, gap.end) };
  const by = {
    row: piece.nodes.length - (gap.end - gap.start),
    field: piece.fields.length - (fieldGap.end - fieldGap.start),
    cut,
  };
  const nodeInstances = spliced(old.nodeInstances, gap, piece.nodeInstances);
  const fieldInstances = spliced(old.fieldInstances, fieldGap, piece.fieldInstances);
  const ownIn = (instances: readonly Instance[], names: readonly string[]) => (row: number) => {
    const instance = instances[row];
    return instance ? ownOf(map, instance, names) : "";
  };
  const nodes = old.nodes.splice(gap, piece.nodes, fieldGap.start, by);
  const fields = old.fields.splice(fieldGap, piece.fields, fieldGap.start, by);
  return {
    text,
    words,
    firstSize: old.firstSize,
    top,
    nodes: withAssignments(nodes, words, ownIn(nodeInstances, NODE_SETTINGS)),
    fields: withAssignments(fields, words, ownIn(fieldInstances, EDITED)),
    sizes: sizesOf((name) => splicedSizes(old.sizes[name], gap, piece.sizes[name])),
    searches: spliced(old.searches, gap, piece.searches),
    nodeInstances,
    fieldInstances,
  };
}

function packingOf(map: RegisterMap, text: string, previous: Packing | undefined): Packing {
  const tops = map.roots.filter(isNode).map(topOf);
  const top = tops.length === 1 ? tops[0] : undefined;
  const next = previous && top && repacked(previous, map, text, top);
  if (next) return next;
  const words = new Vocabulary();
  const piece = pieceOf(map, text, words, tops);
  return { ...piece, text, words, firstSize: words.size, top };
}

/** What only the whole map tells, beside the rows. */
interface Facts {
  readonly toolPlaces: readonly ToolPlace[];
  readonly notes: Columns["notes"];
  /** The names that assignments from elsewhere refer to, in the order of the text. */
  readonly assigned: readonly number[];
  readonly diagnostics: readonly Diagnostic[];
  /** Where the text defines the map of the file, or -1. */
  readonly start: number;
  readonly enums: readonly DeclaredEnum[];
  /** Everything in the text that names a definition. */
  readonly references: readonly SymbolReference[];
}

const NO_FACTS: Facts = {
  toolPlaces: [],
  notes: [],
  assigned: [],
  diagnostics: [],
  start: -1,
  enums: [],
  references: [],
};

/** Buffers of their own, because the page takes them away. */
function columnsOf(map: RegisterMap, packing: Packing, facts: Facts): Columns {
  const { nodes, fields, sizes, searches, nodeInstances, words } = packing;
  const { toolPlaces, notes, assigned, diagnostics, start, enums, references } = facts;
  return withUnseen(packing.text, {
    ...words.finish(),
    kind: new Uint8Array(nodes.get("kind")),
    parent: new Int32Array(nodes.get("parent")),
    end: new Uint32Array(nodes.get("end")),
    nameId: new Uint32Array(nodes.get("nameId")),
    ...sizesOf((name) => sizes[name].slice()),
    ...shiftsOf(toolPlaces, nodeInstances),
    notes,
    enums: sizedEnums(map, enums, nodeInstances),
    enumUses: enumUsesOf(map, new EnumNames(references, enums), packing.fieldInstances),
    hints: hintsOf(diagnostics, {
      fields: packing.fieldInstances,
      starts: fields.get("placeFrom"),
    }),
    count: new Uint32Array(nodes.get("count")),
    dimensionsId: new Uint32Array(nodes.get("dimensionsId")),
    width: new Uint32Array(nodes.get("width")),
    msb0: new Uint8Array(nodes.get("msb0")),
    folderId: new Uint32Array(nodes.get("folderId")),
    flat: new Uint8Array(nodes.get("flat")),
    fieldStart: Uint32Array.from([...nodes.get("fieldStart"), fields.length]),
    nodeSettingsId: new Uint32Array(nodes.get("settingsId")),
    nodeOwnId: new Uint32Array(nodes.get("ownId")),
    nodeAssigned: countIn(assigned, nodes.get("placeFrom"), nodes.get("placeTo")),
    typeNameId: new Uint32Array(nodes.get("typeNameId")),
    level: new Uint8Array(nodes.get("level")),
    isStrided: new Uint8Array(nodes.get("isStrided")),
    unit: new Uint32Array(nodes.get("unit")),
    fit: new Uint8Array(nodes.get("fit")),
    unseenEnd: new Uint32Array(),
    alignment: new Uint32Array(nodes.get("alignment")),
    topAlignment: packing.top?.around.allocation.alignment ?? 1,
    isBridge: packing.top?.around.allocation.isBridge ?? false,
    newWidth: newWidths(packing.text, [start, ...nodes.get("typeFrom")]),
    nodeFrom: new Uint32Array(nodes.get("from")),
    nodeTo: new Uint32Array(nodes.get("to")),
    typeFrom: new Uint32Array(nodes.get("typeFrom")),
    typeTo: new Uint32Array(nodes.get("typeTo")),
    fieldNameId: new Uint32Array(fields.get("nameId")),
    msb: new Uint32Array(fields.get("msb")),
    lsb: new Uint32Array(fields.get("lsb")),
    fieldAccess: new Uint8Array(fields.get("access")),
    softwareId: new Uint32Array(fields.get("softwareId")),
    hardwareId: new Uint32Array(fields.get("hardwareId")),
    resetId: new Uint32Array(fields.get("resetId")),
    fieldSettingsId: new Uint32Array(fields.get("settingsId")),
    fieldTypeNameId: new Uint32Array(fields.get("typeNameId")),
    fieldOwnId: new Uint32Array(fields.get("ownId")),
    fieldAssigned: countIn(assigned, fields.get("placeFrom"), fields.get("placeTo")),
    resetSourceId: new Uint32Array(fields.get("resetSourceId")),
    enumeration: new Uint32Array(fields.get("enumeration")),
    isRanged: new Uint8Array(fields.get("isRanged")),
    fieldFrom: new Uint32Array(fields.get("from")),
    fieldTo: new Uint32Array(fields.get("to")),
    fieldTypeFrom: new Uint32Array(fields.get("typeFrom")),
    fieldTypeTo: new Uint32Array(fields.get("typeTo")),
    ...spansOf(nodes, fields),
    ...searchOf(sizes.address, searches, nodes),
  });
}

/** The columns of a map with the instances behind them, which cannot leave the Worker. */
export interface Packed {
  readonly map: RegisterMap;
  readonly columns: Columns;
  readonly nodes: readonly Node[];
  /** By the places in the columns of the fields. */
  readonly fields: readonly FieldInstance[];
  /** For the next text. */
  readonly packing: Packing;
}

function pack(map: RegisterMap, text: string, facts: Facts, previous?: Packed): Packed {
  const packing = packingOf(map, text, previous?.packing);
  const { nodeInstances, fieldInstances } = packing;
  const columns = columnsOf(map, packing, facts);
  return { map, columns, nodes: nodeInstances, fields: fieldInstances, packing };
}

/** What the page shows of a text without a statement. */
export function packedBlank(map: RegisterMap): Packed {
  return pack(map, "", NO_FACTS);
}

/** Everything that the page shows of a text. The rows of `previous` make it faster. */
export function packedOf(
  project: Project,
  analysis: Exclude<Analysis, { status: "failed" }>,
  previous?: Packed,
): Packed {
  const { map, diagnostics, toolPlaces } = analysis;
  const [root] = map.roots;
  const definition = root?.kind === "addrmap" ? map.definition(root) : undefined;
  const text = project.documents[0]?.text ?? "";
  const enums = enumsIn(text);
  const facts = {
    toolPlaces,
    notes: notesOf(diagnostics),
    assigned: assignedNames(project, analysis),
    diagnostics,
    start: definition?.range.start ?? -1,
    enums,
    references: enums.length > 0 ? analysis.references : [],
  };
  // The names in a map with errors can repeat, and then a place does not tell a statement.
  return pack(map, text, facts, analysis.status === "valid" ? previous : undefined);
}
