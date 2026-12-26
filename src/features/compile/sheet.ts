import { ACCESSES, EFFECT_PROPERTIES, softwareOf, type Access } from "./access.ts";
import { digitsOf, KINDS, SEPARATOR, type Columns, type Kind } from "./columns.ts";
import type { EnumContent } from "./edits.ts";
import { visibleIn } from "./enum-scope.ts";
import { FITS, PLACED, type Rule } from "./layout.ts";
import { textAt } from "./strings.ts";

export interface EnumMember {
  readonly name: string;
  readonly value: bigint;
}

export interface Field {
  readonly name: string;
  /** The numbers of its bits in the text, such as `7:0`, or `0:7` with `msb0`. */
  readonly bits: string;
  /** Both count from the least significant bit, whatever the text does. */
  readonly msb: number;
  readonly lsb: number;
  readonly access: Access;
  readonly software: string;
  readonly hardware: string;
  readonly reset: bigint | undefined;
  /** The signal or the field that gives the reset, or empty. */
  readonly resetSource: string;
}

/** A part of the compiled text. */
export interface Span {
  readonly from: number;
  readonly to: number;
}

export interface Bits {
  readonly msb: number;
  readonly lsb: number;
}

/** A register or a container, and one of the fields of a register, or -1. */
export interface Declaration {
  readonly node: number;
  readonly field: number;
}

/** The element of a container that is open. */
export type ElementOf = (container: number) => number;

/** What changes together with a value, and the name of the type that holds it. */
export interface Shared {
  readonly type: string;
  readonly uses: readonly Declaration[];
}

/** Another value that a change replaces, with the first field that has it, and their number. */
export interface OtherValue {
  readonly use: Declaration;
  readonly count: number;
}

/** Two access codes, such as `w1c` and `rw`. */
export interface AccessChange {
  readonly from: string;
  readonly to: string;
}

/** `queue_t × 12`, if a change has more than one effect. */
export function sharedText(shared: Shared | undefined) {
  if (!shared || shared.uses.length < 2) return undefined;
  return timesText(shared.type, shared.uses.length);
}

export function timesText(name: string, count: number) {
  // `toLocaleString` needs 20 ms for its first number.
  return `${name} × ${`${count}`.replaceAll(/\B(?=(?:\d{3})+$)/gu, ",")}`.trim();
}

/** They belong to an instance. The other values belong to its type. */
const OF_INSTANCE = new Set(["name", "address", "bits"]);
/** The property `name` is a title, and not the name of the instance. */
export const TITLE = "title";

const EFFECTS = ["onwrite", "onread"] as const;
const SOFTWARE_PARTS = ["sw", ...EFFECTS] as const;

function isEffect(property: string): property is (typeof EFFECTS)[number] {
  return property in EFFECT_PROPERTIES;
}

function placesOf(column: Uint32Array, value: number) {
  const places: number[] = [];
  for (let at = column.indexOf(value); at >= 0; at = column.indexOf(value, at + 1)) places.push(at);
  return places;
}

/** The columns of the registers, or those of the fields. */
interface Places {
  readonly own: Uint32Array;
  readonly type: Uint32Array;
  readonly typeName: Uint32Array;
  readonly name: Uint32Array;
  readonly owns: Uint32Array;
}

/** The places with the same value as this one. */
function sameAs(column: Uint32Array, place: number) {
  return placesOf(column, column[place] ?? 0);
}

export function bitsText({ msb, lsb }: Bits) {
  return msb === lsb ? `${msb}` : `${msb}:${lsb}`;
}

/** The map of one valid text. A node is a number from 0 to `size`, in the order of the text. */
export class Sheet {
  readonly #columns: Columns;
  /** The addresses as pairs of numbers, low before high, because a list reads one for each row. */
  readonly #halves: Uint32Array;
  readonly size: number;
  readonly registers: number;
  /** Whether the text counts the bits of all registers from the most significant one. */
  readonly msb0: boolean;

  /** What else `systemrdl-compiler` does with the fields of some registers. */
  readonly #notes: ReadonlyMap<number, readonly string[]>;

  constructor(columns: Columns) {
    this.#columns = columns;
    const { buffer, byteOffset, length } = columns.address;
    this.#halves = new Uint32Array(buffer, byteOffset, length * 2);
    this.size = columns.kind.length;
    this.registers = columns.searchNode.length;
    this.msb0 = this.registers > 0 && columns.searchNode.every((node) => this.isMsb0(node));
    this.#notes = this.#placeNotes();
  }

  #string(place = 0) {
    return textAt(this.#columns, place);
  }

  /** The columns of the search, which `find` reads as a whole. */
  get index() {
    const { search, searchNode, searchParts } = this.#columns;
    return { search, searchNode, searchParts };
  }

  kind(node: number): Kind {
    return KINDS[this.#columns.kind[node] ?? 0] ?? "reg";
  }

  isRegister(node: number) {
    return this.#columns.kind[node] === 0;
  }

  parent(node: number) {
    return this.#columns.parent[node] ?? -1;
  }

  end(node: number) {
    return this.#columns.end[node] ?? this.size;
  }

  /** The nodes directly in a container, or at the top for -1. */
  membersOf(parent: number) {
    const members: number[] = [];
    const end = parent < 0 ? this.size : this.end(parent);
    for (let node = parent + 1; node < end; node = this.end(node)) members.push(node);
    return members;
  }

  /** The node before one in the same container, or -1. */
  before(node: number) {
    const around = this.parent(node);
    let before = node - 1;
    if (before === around) return -1;
    while (this.parent(before) !== around) before = this.parent(before);
    return before;
  }

  isFlat(node: number) {
    return this.#columns.flat[node] === 1;
  }

  name(node: number) {
    return this.nameWith(this.nameId(node));
  }

  /** Equal numbers mean equal names. */
  nameId(node: number) {
    return this.#columns.nameId[node] ?? 0;
  }

  nameWith(id: number) {
    return this.#string(id);
  }

  dimensions(node: number) {
    return this.#string(this.#columns.dimensionsId[node]);
  }

  /** The number of containers around a node that have a row. */
  depth(node: number) {
    let depth = 0;
    for (let around = this.parent(node); around >= 0; around = this.parent(around)) {
      if (!this.isFlat(around)) depth += 1;
    }
    return depth;
  }

  /** Equal numbers mean equal folders. */
  folderId(node: number) {
    return this.#columns.folderId[node] ?? 0;
  }

  folder(node: number) {
    return this.#string(this.folderId(node));
  }

  address(node: number) {
    return this.#columns.address[node] ?? 0n;
  }

  /** The address in the open elements around a node. */
  addressIn(node: number, elementOf: ElementOf) {
    let address = this.address(node);
    for (let around = this.parent(node); around >= 0; around = this.parent(around)) {
      address += this.stride(around) * BigInt(elementOf(around));
    }
    return address;
  }

  /** Whether the text gives the address. */
  isPlaced(node: number) {
    return this.#columns.level[node] === PLACED;
  }

  /** How exact the place of a node without one is, or what `PLACED` says. */
  level(node: number) {
    return this.#columns.level[node] ?? PLACED;
  }

  /** Whether the size of a container follows from something that the map does not have. */
  hasUnseenEnd(container: number) {
    return this.#columns.unseenEnd.includes(container);
  }

  /** Whether something that the map does not have stands before a field that follows from it. */
  isBehindUnseen({ node, field }: Declaration) {
    const { fieldStart, isRanged } = this.#columns;
    const isPlaced = isRanged[(fieldStart[node] ?? 0) + field] === 1;
    return !isPlaced && this.startOf({ node, field }) !== this.field(node, field).lsb;
  }

  /** What all offsets in a container are a multiple of. */
  alignment(container: number) {
    const { alignment, topAlignment } = this.#columns;
    return BigInt(container < 0 ? topAlignment : (alignment[container] ?? 1));
  }

  /** What the offset of a register in its container is a multiple of. */
  registerStep(container: number, width: number) {
    const [bytes, alignment] = [BigInt(width / 8), this.alignment(container)];
    return bytes > alignment ? bytes : alignment;
  }

  /** Whether only maps can be at the top. */
  get isBridge() {
    return this.#columns.isBridge;
  }

  /** The bits of a new register in a container, and whether its text has to say so. */
  newRegister(container: number) {
    const width = this.#columns.newWidth[container + 1] ?? 32;
    const isInMemory = container >= 0 && this.kind(container) === "mem";
    const most = isInMemory ? this.width(container) : width;
    return most < width ? { width: most, isWritten: true } : { width, isWritten: false };
  }

  /** Whether the text gives the stride. */
  isStrided(node: number) {
    return this.#columns.isStrided[node] === 1;
  }

  /** How the library finds the address if the text has none. */
  rule(node: number): Rule {
    const { unit, fit } = this.#columns;
    return { unit: BigInt(unit[node] ?? 1), fit: FITS[fit[node] ?? 0] ?? "unit" };
  }

  /** The nodes after this one whose addresses follow from it, because the text gives them none. */
  followersOf(node: number): readonly number[] {
    const after: number[] = [];
    const end = this.parent(node) < 0 ? this.size : this.end(this.parent(node));
    for (let next = this.end(node); next < end && !this.isPlaced(next); next = this.end(next)) {
      after.push(next);
    }
    return after;
  }

  /** The fields whose bits follow from this one, because the text gives them none. */
  fieldsBehind({ node, field }: Declaration): readonly number[] {
    const { fieldStart, isRanged } = this.#columns;
    const start = fieldStart[node] ?? 0;
    const inText = this.#fieldsInText(node);
    const after = inText.slice(inText.indexOf(field) + 1);
    const end = after.findIndex((index) => isRanged[start + index] === 1);
    return end < 0 ? after : after.slice(0, end);
  }

  /** The first bit that is free for a field, or for the one after it if this one goes away. */
  startOf({ node, field }: Declaration) {
    const inText = this.#fieldsInText(node);
    const before = inText[inText.indexOf(field) - 1];
    return before === undefined ? 0 : this.field(node, before).msb + 1;
  }

  #fieldsInText(node: number) {
    return Array.from({ length: this.fieldCount(node) }, (_, index) => index).toSorted(
      // One statement can make several fields.
      (a, b) =>
        this.fieldSpan(node, a).from - this.fieldSpan(node, b).from ||
        this.field(node, a).lsb - this.field(node, b).lsb,
    );
  }

  /** The node with a path, or -1. */
  nodeAt(path: string) {
    let found = -1;
    for (const name of path.split(".")) {
      found = this.membersOf(found).find((node) => this.name(node) === name) ?? -1;
      if (found < 0) break;
    }
    return found;
  }

  /** The address inside the container. */
  offset(node: number) {
    return this.address(node) - this.address(this.parent(node));
  }

  /** Where the last element ends inside the container. */
  endOffset(node: number) {
    return node < 0 ? 0n : this.offset(node) + this.extent(node);
  }

  /** The largest end of some nodes of one container. */
  largestEnd(from: number, until: number) {
    let largest = 0n;
    const most = this.bytes(this.parent(from));
    // The last node is nearly always the one at the end.
    let node = from >= until ? -1 : this.#lastBefore(from, until);
    for (; node >= from && largest !== most; node = this.before(node)) {
      const end = this.endOffset(node);
      if (end > largest) largest = end;
    }
    return largest;
  }

  #lastBefore(from: number, until: number) {
    let last = until - 1;
    while (this.parent(last) !== this.parent(from)) last = this.parent(last);
    return last;
  }

  /** The digits before the last four. Equal numbers mean equal digits. */
  page(node: number) {
    const [low, high] = [this.#halves[2 * node] ?? 0, this.#halves[2 * node + 1] ?? 0];
    return high * 0x10000 + (low >>> 16);
  }

  stride(node: number) {
    return this.#columns.stride[node] ?? 0n;
  }

  /** The bytes of one element. */
  bytes(node: number) {
    return this.#columns.bytes[node] ?? 0n;
  }

  /** The bytes from its start to the end of its last element. */
  extent(node: number) {
    return this.stride(node) * BigInt(this.count(node) - 1) + this.bytes(node);
  }

  /** What `systemrdl-compiler` adds to the address. */
  addressShift(node: number) {
    return this.#columns.addressShift[node] ?? 0n;
  }

  strideShift(node: number) {
    return this.#columns.strideShift[node] ?? 0n;
  }

  /** What else `systemrdl-compiler` does with a register or with its fields. */
  notes(node: number) {
    return this.#notes.get(node) ?? [];
  }

  #placeNotes() {
    const notes = new Map<number, readonly string[]>();
    for (const { at, name, rejects, fact } of this.#columns.notes) {
      const [found] = this.declarationsAt(at, 1);
      if (!found) continue;
      const { node, field, span } = found;
      const own = field < 0 ? name : this.field(node, field).name;
      const text = rejects ? `rejects ${own && `${own}: `}${fact}` : `${own} ${fact}`;
      const isDefault = !this.isRegister(node) && name !== "";
      const nodes = isDefault ? this.#firstWith(node, name) : this.#madeBy(span);
      for (const one of nodes) {
        notes.set(one, [...(notes.get(one) ?? []), text]);
      }
    }
    return notes;
  }

  /** The first register in a container that has this field. */
  #firstWith(container: number, field: string) {
    for (let node = container + 1; node < this.end(container); node += 1) {
      if (this.fields(node).some(({ name }) => name === field)) return [node];
    }
    return [];
  }

  /** The registers and containers that `systemrdl-compiler` can have in another way. */
  get different(): readonly number[] {
    const nodes = new Set([...this.#columns.shiftedNode, ...this.#notes.keys()]);
    return [...nodes].toSorted((a, b) => a - b);
  }

  /** What is unusual about the text, without an effect on the map. */
  get hints() {
    return this.#columns.hints;
  }

  /** The hints for the fields of a register, each with the name of its field. */
  hintsOf(node: number) {
    const { hints, fieldStart } = this.#columns;
    const start = fieldStart[node] ?? 0;
    return this.fields(node).flatMap(({ name }, index) => {
      const { from, to } = this.fieldSpan(node, index);
      const inside = hints.filter(
        (hint) =>
          from <= hint.from && hint.from < to && (hint.fields?.includes(start + index) ?? true),
      );
      return inside.map(({ fact }) => `${name} ${fact}`);
    });
  }

  count(node: number) {
    return this.#columns.count[node] ?? 1;
  }

  /** The bits of a register, or of an entry of a memory. */
  width(node: number) {
    return this.#columns.width[node] ?? 32;
  }

  isMsb0(node: number) {
    return this.#columns.msb0[node] === 1;
  }

  /** Bits of a register with the numbers of its text, or the other way round. */
  numbered(node: number, { msb, lsb }: Bits): Bits {
    const last = this.width(node) - 1;
    return this.isMsb0(node) ? { msb: last - msb, lsb: last - lsb } : { msb, lsb };
  }

  fieldCount(node: number) {
    const { fieldStart } = this.#columns;
    return (fieldStart[node + 1] ?? 0) - (fieldStart[node] ?? 0);
  }

  field(node: number, index: number): Field {
    const columns = this.#columns;
    const place = (columns.fieldStart[node] ?? 0) + index;
    const reset = this.#string(columns.resetId[place]);
    const [msb = 0, lsb = 0] = [columns.msb[place], columns.lsb[place]];
    return {
      name: this.#string(columns.fieldNameId[place]),
      bits: bitsText(this.numbered(node, { msb, lsb })),
      msb,
      lsb,
      access: ACCESSES[columns.fieldAccess[place] ?? 0] ?? "readWrite",
      software: this.#string(columns.softwareId[place]),
      hardware: this.#string(columns.hardwareId[place]),
      reset: reset === "" ? undefined : BigInt(reset),
      resetSource: this.#string(columns.resetSourceId[place]),
    };
  }

  fieldWidth(field: Declaration) {
    const { msb, lsb } = this.#columns;
    const place = this.#fieldPlace(field);
    return (msb[place] ?? 0) - (lsb[place] ?? 0) + 1;
  }

  fields(node: number): readonly Field[] {
    return Array.from({ length: this.fieldCount(node) }, (_, index) => this.field(node, index));
  }

  /** The properties that the text sets on a register, or on one of its fields. */
  settings({ node, field }: Declaration): ReadonlyMap<string, string> {
    const { nodeSettingsId, fieldSettingsId, fieldStart } = this.#columns;
    const text = this.#string(
      field < 0 ? nodeSettingsId[node] : fieldSettingsId[(fieldStart[node] ?? 0) + field],
    );
    const parts = text === "" ? [] : text.split(SEPARATOR);
    const settings = new Map<string, string>();
    for (let at = 0; at < parts.length; at += 2) settings.set(parts[at] ?? "", parts[at + 1] ?? "");
    return settings;
  }

  members(node: number, index: number): readonly EnumMember[] {
    const { fieldStart, enumeration, enumStart, memberNameId, memberValueId } = this.#columns;
    const place = enumeration[(fieldStart[node] ?? 0) + index] ?? 0;
    if (place === 0) return [];
    const [from = 0, to = 0] = [enumStart[place - 1], enumStart[place]];
    return Array.from({ length: to - from }, (_, member) => ({
      name: this.#string(memberNameId[from + member]),
      value: BigInt(this.#string(memberValueId[from + member])),
    }));
  }

  /** The names of all enums in the text. */
  get enumNames(): readonly string[] {
    return this.#columns.enums.map(({ name }) => name);
  }

  /** The names of the enums that a field can have, and the others that a choice changes with it. */
  enumsFor(field: Declaration): readonly string[] {
    const width = this.leastWidth(this.sharedBy(field, "encode").uses);
    const visible = visibleIn(this.#columns.enums, this.#encodeSpan(this.#fieldPlace(field)));
    return [...visible.values()].filter(({ bits }) => bits <= width).map(({ name }) => name);
  }

  leastWidth(fields: readonly Declaration[]) {
    return fields.reduce((width, field) => Math.min(width, this.fieldWidth(field)), 64);
  }

  /** All fields with the same enum as this one, because one definition is for all of them. */
  withSameEnum(from: Declaration): readonly Declaration[] {
    return this.#enumUses(from)?.fields.map((place) => this.#fieldAt(place)) ?? [from];
  }

  /** The fields whose reset is a value of this enum of a field that a change replaces. */
  resetsWith(field: Declaration, from: EnumContent, to: EnumContent): readonly Declaration[] {
    const resets = this.#enumUses(field)?.resets;
    const values = new Map(to.members.map(({ was, value }) => [was, value]));
    const changed = from.members.filter(({ name, value }) => (values.get(name) ?? value) !== value);
    const places = new Set(changed.flatMap(({ name }) => resets?.get(name) ?? []));
    return [...places].toSorted((one, other) => one - other).map((place) => this.#fieldAt(place));
  }

  #enumUses(field: Declaration) {
    const own = this.#fieldPlace(field);
    return this.#columns.enumUses.find(({ fields }) => fields.includes(own));
  }

  #fieldPlace({ node, field }: Declaration) {
    return (this.#columns.fieldStart[node] ?? 0) + field;
  }

  /** The part of the text that gives a field its enum: its type, or an assignment from outside. */
  #encodeSpan(place: number): Span {
    const { fieldOwnId, fieldTypeFrom, fieldTypeTo } = this.#columns;
    const outside = this.#ownPlace(fieldOwnId, place, "encode")?.split("@")[1];
    if (outside !== undefined) return { from: Number(outside), to: Number(outside) };
    return { from: fieldTypeFrom[place] ?? 0, to: fieldTypeTo[place] ?? 0 };
  }

  /** Where the text makes this register or container. */
  span(node: number): Span {
    const { nodeFrom, nodeTo } = this.#columns;
    return { from: nodeFrom[node] ?? 0, to: nodeTo[node] ?? 0 };
  }

  /** Where the text describes it. This is the same place if the type has no use elsewhere. */
  typeSpan(node: number): Span {
    const { typeFrom, typeTo } = this.#columns;
    return { from: typeFrom[node] ?? 0, to: typeTo[node] ?? 0 };
  }

  fieldSpan(node: number, index: number): Span {
    const { fieldStart, fieldFrom, fieldTo } = this.#columns;
    const place = (fieldStart[node] ?? 0) + index;
    return { from: fieldFrom[place] ?? 0, to: fieldTo[place] ?? 0 };
  }

  fieldTypeSpan(node: number, index: number): Span {
    const { fieldStart, fieldTypeFrom, fieldTypeTo } = this.#columns;
    const place = (fieldStart[node] ?? 0) + index;
    return { from: fieldTypeFrom[place] ?? 0, to: fieldTypeTo[place] ?? 0 };
  }

  /** All nodes that the same part of the text makes, for example in two uses of one container. */
  instancesOf(node: number): readonly number[] {
    return sameAs(this.#columns.nodeFrom, node);
  }

  #fieldAt(place: number): Declaration {
    const { fieldStart } = this.#columns;
    const node = countUpTo(fieldStart, place) - 1;
    return { node, field: place - (fieldStart[node] ?? 0) };
  }

  /** The closest type with a name around the text of a node, or around its fields. */
  #typeAround(node: number) {
    for (let around = node; around >= 0; around = this.parent(around)) {
      const name = this.#string(this.#columns.typeNameId[around]);
      if (name !== "") return name;
    }
    return "";
  }

  /** Where a register or a field has this property if not in its type. */
  #ownPlace(owns: Uint32Array, place: number, property: string) {
    const names = this.#string(owns[place]).split(SEPARATOR);
    if (OF_INSTANCE.has(property)) return undefined;
    const own = property === TITLE ? "name" : property;
    const forms = isEffect(own) ? EFFECT_PROPERTIES[own] : [own];
    return names.find((name) => forms.some((form) => form === name.split("@")[0]));
  }

  /** `PORT.Q0`, or nothing for the map of the whole file. */
  path(node: number): string {
    if (node < 0) return "";
    const around = this.path(this.parent(node));
    return around === "" ? this.name(node) : `${around}.${this.name(node)}`;
  }

  /** The path of what is around a register or a field. */
  around({ node, field }: Declaration) {
    return this.path(field < 0 ? this.parent(node) : node);
  }

  /** The name in the text, so without the dimensions. */
  nameOf({ node, field }: Declaration) {
    return field < 0 ? this.name(node) : this.field(node, field).name.replace(/\[.*$/u, "");
  }

  /** What the declaration at a place of the compiled text makes there. */
  useAt(position: number, { around, name }: { readonly around: string; readonly name: string }) {
    const found = this.declarationsAt(position, 1)[0];
    const uses = found ? this.usesOf(found).filter((use) => this.around(use) === around) : [];
    return uses.find((use) => this.nameOf(use) === name) ?? uses[0];
  }

  /** All that the same part of the text makes, for example in two uses of a type. */
  usesOf({ node, field }: Declaration): readonly Declaration[] {
    const { fieldStart, fieldFrom } = this.#columns;
    if (field < 0) return this.instancesOf(node).map((use) => ({ node: use, field }));
    const place = (fieldStart[node] ?? 0) + field;
    return sameAs(fieldFrom, place).map((use) => this.#fieldAt(use));
  }

  #placesOf(field: number): Places {
    const columns = this.#columns;
    if (field < 0) {
      const { nodeFrom, typeFrom, typeNameId, nameId, nodeOwnId } = columns;
      return { own: nodeFrom, type: typeFrom, typeName: typeNameId, name: nameId, owns: nodeOwnId };
    }
    const { fieldFrom, fieldTypeFrom, fieldTypeNameId, fieldNameId, fieldOwnId } = columns;
    return {
      own: fieldFrom,
      type: fieldTypeFrom,
      typeName: fieldTypeNameId,
      name: fieldNameId,
      owns: fieldOwnId,
    };
  }

  /** The places that get a value together: those of one instance, or all uses of its type. */
  #sharing({ node, field }: Declaration, property: string) {
    const { own, type, typeName, name, owns } = this.#placesOf(field);
    const place = field < 0 ? node : (this.#columns.fieldStart[node] ?? 0) + field;
    const from = this.#ownPlace(owns, place, property);
    /** Most uses have the same text, so each text is read once. */
    const isSame = new Map<number, boolean>();
    const hasSame = (use: number) => {
      const text = owns[use] ?? 0;
      const known = isSame.get(text) ?? this.#ownPlace(owns, use, property) === from;
      isSame.set(text, known);
      return known;
    };
    const isOwn = OF_INSTANCE.has(property) || from !== undefined;
    const column = isOwn ? own : type;
    return {
      type: isOwn ? 0 : (typeName[place] ?? 0),
      /** An assignment from outside has its place behind its name. */
      isOutside: from?.includes("@") === true,
      uses: () => sameAs(column, place).filter((use) => has(use)),
      has,
    };

    function has(use: number) {
      // One statement can make more than one instance.
      if (column[use] !== column[place] || (isOwn && name[use] !== name[place])) return false;
      return hasSame(use);
    }
  }

  /** The access of a field has its effects in properties of their own. */
  #sharings(from: Declaration, property: string) {
    const properties = property === "sw" ? SOFTWARE_PARTS : [property];
    return properties.map((name) => ({ name, ...this.#sharing(from, name) }));
  }

  /** The places where a change from one access to another one writes. */
  #writtenBy(from: Declaration, change: AccessChange) {
    const all = SOFTWARE_PARTS.map((name) => ({ name, ...this.#sharing(from, name) }));
    const [now, next] = [softwareOf(change.from), softwareOf(change.to)];
    const outside = all.filter(({ isOutside }) => isOutside);
    return all
      .filter(({ name }) => now[name] !== next[name])
      .flatMap((one) => {
        if (one.name === "sw" || next[one.name] === undefined) return [one];
        // A new effect goes where the text sets the access.
        const places = outside.filter(({ name }) => name === "sw" || name === one.name);
        return places.length > 0 ? places : [one];
      });
  }

  /** The places where a change of this value can write. */
  #written(from: Declaration, property: string) {
    const all = this.#sharings(from, property);
    if (property !== "sw" || all[0]?.isOutside !== true) return all;
    // Then a new effect goes outside too, and only an old one has to leave the type.
    const software = softwareOf(this.field(from.node, from.field).software);
    return all.filter(({ name, isOutside }) =>
      isEffect(name) ? isOutside || software[name] !== undefined : true,
    );
  }

  /** How many assignments from outside go with some declarations. Two uses can have the same one. */
  assignmentsTo(declarations: readonly Declaration[]) {
    const counts = new Map<string, number>();
    for (const { node, field } of declarations) {
      const { own, name } = this.#placesOf(field);
      const place = field < 0 ? node : (this.#columns.fieldStart[node] ?? 0) + field;
      const { nodeAssigned, fieldAssigned } = this.#columns;
      const count = (field < 0 ? nodeAssigned : fieldAssigned)[place] ?? 0;
      counts.set(`${own[place]}:${name[place]}`, count);
    }
    return counts.values().reduce((sum, count) => sum + count, 0);
  }

  /** What else a change of this value changes. An access can have only some of its parts changed. */
  sharedBy(from: Declaration, property: string, access?: AccessChange): Shared {
    const written = access ? this.#writtenBy(from, access) : this.#written(from, property);
    const uses = [...new Set(written.flatMap((one) => one.uses()))].toSorted((a, b) => a - b);
    const type = written.find((one) => one.type !== 0)?.type ?? 0;
    const around = from.field < 0 && type === 0 ? this.parent(from.node) : from.node;
    const isField = from.field >= 0;
    return {
      type: type === 0 ? this.#typeAround(around) : this.#string(type),
      uses: uses.map((use) => (isField ? this.#fieldAt(use) : { node: use, field: -1 })),
    };
  }

  /** The numbers that are equal for two fields with the same value. */
  #valueOf(property: string): readonly ArrayLike<number>[] | undefined {
    const { resetId, resetSourceId, softwareId, hardwareId, msb, lsb } = this.#columns;
    if (property === "reset") return [resetId, resetSourceId];
    if (property === "bits") return [msb, lsb];
    if (property === "sw") return [softwareId];
    return property === "hw" ? [hardwareId] : undefined;
  }

  /**
   * The values that the uses of one text have beside this one, for example from a parameter. A change
   * gives all of them the same value. Each has its first use, and tells how many there are.
   */
  otherValues(from: Declaration, property: string): readonly OtherValue[] {
    const parts = this.#valueOf(property);
    if (from.field < 0 || !parts) return [];
    const place = (this.#columns.fieldStart[from.node] ?? 0) + from.field;
    const keyOf = (use: number) => parts.map((column) => column[use]).join();
    const own = keyOf(place);
    const found = new Map<string, { place: number; count: number }>();
    const [first, ...others] = this.#sharings(from, property);
    for (const use of first?.uses() ?? []) {
      if (!others.every(({ has }) => has(use))) continue;
      const key = keyOf(use);
      const known = found.get(key);
      if (known) known.count += 1;
      else if (key !== own) found.set(key, { place: use, count: 1 });
    }
    return [...found.values()].map(({ place: use, count }) => ({ use: this.#fieldAt(use), count }));
  }

  /** The fields of a register that a change of this value changes. */
  sharedFields(from: Declaration, property: string, node: number): readonly number[] {
    const all = this.#sharings(from, property);
    const start = this.#columns.fieldStart[node] ?? 0;
    return Array.from({ length: this.fieldCount(node) }, (_, field) => field).filter((field) =>
      all.every(({ has }) => has(start + field)),
    );
  }

  /** All registers that a declaration makes or describes, for example all uses of a type. */
  registersOf(span: Span): readonly number[] {
    return this.#madeBy(span).filter((node) => this.isRegister(node));
  }

  /** The same with the containers. */
  #madeBy({ from }: Span): readonly number[] {
    const { nodeFrom, typeFrom, fieldFrom, fieldTypeFrom, fieldStart } = this.#columns;
    const nodes = [nodeFrom, typeFrom].flatMap((column) => placesOf(column, from));
    const fields = [fieldFrom, fieldTypeFrom].flatMap((column) => placesOf(column, from));
    const around = fields.map((field) => countUpTo(fieldStart, field) - 1);
    return [...new Set([...nodes, ...around])];
  }

  /**
   * The declarations around a place in the compiled text, from the smallest one outwards. Where two
   * touch, `side` tells whether the one before the place counts, or the one after it.
   */
  declarationsAt(
    position: number,
    side: -1 | 1,
  ): readonly (Declaration & { readonly span: Span })[] {
    const { spanFrom, spanTo, spanParent, spanNode, spanField, fieldStart } = this.#columns;
    const found: (Declaration & { readonly span: Span })[] = [];
    let at = countUpTo(spanFrom, side < 0 ? position - 1 : position) - 1;
    for (; at >= 0; at = spanParent[at] ?? -1) {
      const [span, node] = [{ from: spanFrom[at] ?? 0, to: spanTo[at] ?? 0 }, spanNode[at] ?? 0];
      const place = spanField[at] ?? -1;
      const field = place < 0 ? -1 : place - (fieldStart[node] ?? 0);
      if (position <= span.to) found.push({ node, field, span });
    }
    return found;
  }
}

/** The number of values at the start of a sorted list that are at most `limit`. */
export function countUpTo(list: ArrayLike<number>, limit: number) {
  let [low, high] = [0, list.length];
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((list[middle] ?? 0) <= limit) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** `0x2021_0110` as the part before the last four digits and those four. */
export function addressParts(address: bigint): readonly [prefix: string, offset: string] {
  const digits = digitsOf(address);
  return [`0x${digits.slice(0, -4)}_`, digits.slice(-4)];
}
