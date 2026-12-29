import {
  accessOf,
  resetName,
  type ResetValue,
  bitsAfter,
  bitsText,
  fieldMovesIn,
  Layout,
  movesIn,
  softwareOf,
  type Bits,
  type ElementOf,
  type Field,
  type MapEdit,
  type Part,
  type Sheet,
} from "#features/compile";
import { hexOf } from "#lib/hex.ts";
import { finish, type Steps } from "#lib/steps.ts";
import { addressText, largest, parseBits, parseName, parseNumber } from "./numbers.ts";
import { distanceFor, conflictIn, obstacleIn } from "./reach.ts";

/** A register as the form shows it. With a draft, it has the values that a commit would give it. */
export interface Register {
  readonly node: number;
  readonly name: string;
  /** With the elements of the containers that are open. */
  readonly address: bigint;
  readonly elementOf: ElementOf;
  readonly fields: readonly Field[];
}

export type BoxKey =
  | "name"
  | "address"
  | "field"
  | "bits"
  | "reset"
  | "software"
  | "hardware"
  | "displayName"
  | "desc"
  /** The folder of a register, as a path. */
  | "folder"
  /** The value that the user decodes, and the part of it in one field. */
  | "word"
  | "value";

/** One value of a register, or of one of its fields. */
export interface Box {
  readonly field: number;
  readonly key: BoxKey;
}

const PROPERTIES: Readonly<Record<string, string | undefined>> = {
  field: "name",
  software: "sw",
  hardware: "hw",
  folder: "name",
  "reset-menu": "reset",
  "value-menu": undefined,
  word: undefined,
  value: undefined,
};

/** The property that a control sets, or nothing if its value never reaches the text. */
export function propertyOf(key: string) {
  return key in PROPERTIES ? PROPERTIES[key] : key;
}

/** The part of a field that a box changes. */
export function partOf(field: Field, key: BoxKey): Partial<Field> {
  const { msb, lsb, bits, name, software, access, hardware, reset, resetSource } = field;
  if (key === "bits") return { msb, lsb, bits };
  if (key === "field") return { name };
  if (key === "software") return { software, access };
  if (key === "hardware") return { hardware };
  return key === "reset" ? { reset, resetSource } : {};
}

type WithoutPlace<T> = T extends unknown ? Omit<T, "at"> : never;
export type Assignment = WithoutPlace<Exclude<MapEdit, { kind: "addRegister" }>>;

/** What a text in a box means. */
export interface Trial {
  readonly error?: string;
  /** What the value is in another notation. */
  readonly note?: string;
  /** The address if something else has it. */
  readonly takenAddress?: bigint;
  /** What moves with it, because its place follows from this one. */
  readonly also?: readonly Part[];
  /** The fields that do that. */
  readonly movedFields?: readonly number[];
  /** Nothing if the text means the value that is there. */
  readonly assignment?: Assignment;
  /** The decoded value with this one in it. It never reaches the text. */
  readonly word?: bigint;
  readonly register: Register;
}

function unset(register: Register, error: string): Trial {
  return { register, error };
}

function siblingsOf(sheet: Sheet, node: number) {
  return sheet.membersOf(sheet.parent(node)).filter((other) => other !== node);
}

function nameTrial(sheet: Sheet, register: Register, text: string): Trial {
  const parsed = parseName(text);
  if ("error" in parsed) return unset(register, parsed.error);
  const name = parsed.value;
  if (name === register.name) return { register };
  const isUsed = siblingsOf(sheet, register.node).some((other) => sheet.name(other) === name);
  if (isUsed) return unset(register, "Name in use");
  return { register: { ...register, name }, assignment: { kind: "name", name } };
}

/** The register with the new offset, or `undefined` for the one that follows from the text. */
function* placed(sheet: Sheet, register: Register, given: bigint | undefined): Steps<Trial> {
  const { node, elementOf } = register;
  const own = offsetsWith(sheet, node, given);
  const layout = yield* Layout.steps(sheet, { offsets: own });
  const obstacle = obstacleIn(sheet, layout);
  if (obstacle !== undefined) return unset(register, obstacle);
  const address = layout.address(node, elementOf);
  if (address + sheet.extent(node) > 1n << 64n) return unset(register, "Max 64 bits");
  const [one] = (yield* layout.clashIn(sheet.parent(node))) ?? [];
  if (one === node) {
    return { register, error: "In use", ...(given !== undefined && { takenAddress: address }) };
  }
  const conflict = yield* conflictIn(sheet, layout, own.keys());
  if (conflict !== undefined) return unset(register, conflict);
  yield;
  const { label, told } = movesIn(sheet, layout, own);
  const follows = given === undefined ? { follows: layout.offset(node) } : {};
  return {
    register: { ...register, address },
    note: addressText(address),
    also: label,
    assignment: {
      kind: "offset",
      offset: given,
      ...follows,
      address: layout.address(node),
      also: told,
    },
  };
}

/** The same offset in all uses of the text of a register. */
function offsetsWith(sheet: Sheet, node: number, offset: bigint | undefined) {
  const { uses } = sheet.sharedBy({ node, field: -1 }, "address");
  return new Map(uses.map((use) => [use.node, offset]));
}

/** What a text means for the address. In a large map, that needs many steps. */
export function* addressTrial(sheet: Sheet, register: Register, text: string): Steps<Trial> {
  const { node, elementOf } = register;
  if (text.trim() === "") {
    return sheet.isPlaced(node) ? yield* placed(sheet, register, undefined) : { register };
  }
  const parsed = parseNumber(text, "hex");
  if ("error" in parsed) return unset(register, parsed.error);
  const address = parsed.value;
  if (address === register.address) return { register };
  const offset = sheet.offset(node);
  const { uses } = sheet.sharedBy({ node, field: -1 }, "address");
  function* refusalAt(by: bigint): Steps<string | undefined> {
    return (yield* placed(sheet, register, offset + by)).error;
  }
  const layoutWith = (by: bigint) => {
    const offsets = new Map(uses.map((use) => [use.node, offset + by]));
    return Layout.steps(sheet, { offsets }, node);
  };
  const target = { address, elementOf };
  const distance = yield* distanceFor(sheet, [node], target, { layoutWith, refusalAt });
  if (typeof distance === "string") return unset(register, distance);
  return yield* placed(sheet, register, offset + distance);
}

function directionOf(field: Field) {
  const { sw } = softwareOf(field.software);
  return sw === "w1" ? "w" : sw;
}

function isShared(one: Field, other: Field) {
  const [first, second] = [directionOf(one), directionOf(other)];
  return (first === "r" && second === "w") || (first === "w" && second === "r");
}

function meet(one: Bits, other: Bits) {
  return one.lsb <= other.msb && other.lsb <= one.msb;
}

function bitsTrial(sheet: Sheet, register: Register, index: number, text: string): Trial {
  const { node, fields } = register;
  const field = fields[index];
  if (!field) return { register };
  const parsed = parseBits(text, sheet.isMsb0(node));
  if ("error" in parsed) return unset(register, parsed.error);
  const width = sheet.width(node);
  const place = sheet.numbered(node, parsed.value);
  const { msb, lsb } = place;
  if (Math.max(parsed.value.msb, parsed.value.lsb) >= width) {
    return unset(register, `Max bit ${width - 1}`);
  }
  if (msb === field.msb && lsb === field.lsb) return { register };
  const most = largest(msb - lsb + 1);
  if (field.reset !== undefined && field.reset > most) {
    return unset(register, `Reset exceeds ${hexOf(most)}`);
  }

  // The numbers of the fields are those of the sheet.
  const behind = bitsAfter(sheet, { node, field: index }, msb + 1);
  const unseen = [...behind.keys()].find((at) => sheet.isBehindUnseen({ node, field: at }));
  if (unseen !== undefined) return unset(register, `Hidden before ${fields[unseen]?.name}`);
  const moved = new Map([[index, place], ...behind]);
  const next = fields.map((one, at) => {
    const bits = moved.get(at);
    return bits ? { ...one, ...bits, bits: bitsText(sheet.numbered(node, bits)) } : one;
  });
  for (const [at, one] of next.entries()) {
    if (!moved.has(at)) continue;
    if (one.msb >= width) return unset(register, `${one.name} exceeds bit ${width - 1}`);
    const other = next.find((its) => its !== one && meet(its, one) && !isShared(its, one));
    if (!other) continue;
    const error = `Overlaps ${other.name}`;
    return unset(register, at === index ? error : `${one.name} ${error.toLowerCase()}`);
  }
  const uses = sheet.sharedBy({ node, field: index }, "bits").uses.map((use) => use.node);
  const { label, told } = fieldMovesIn(sheet, behind, uses);
  return {
    register: { ...register, fields: next },
    also: label,
    movedFields: [...behind.keys()],
    assignment: {
      kind: "bits",
      from: sheet.numbered(node, field),
      to: parsed.value,
      also: told,
    },
  };
}

/** The number in the notation that the user did not type. */
function otherNotation(text: string, value: bigint) {
  return /0x|'h/iu.test(text) ? `${value} dec` : hexOf(value);
}

export function resetTrial(
  register: Register,
  index: number,
  value: ResetValue,
  note?: string,
): Trial {
  const field = register.fields[index];
  if (!field) return { register };
  const reset = typeof value === "object" ? value.value : value;
  const resetSource = typeof value === "object" ? resetName(value) : "";
  const notation = note === undefined ? {} : { note };
  // A default can name an outer enum. Only the worker knows which declaration the selection binds.
  if (typeof value !== "object" && reset === field.reset && !field.resetSource)
    return { register, ...notation };
  const most = largest(field.msb - field.lsb + 1);
  if (reset !== undefined && reset > most) return unset(register, `Max ${hexOf(most)}`);
  return {
    register: {
      ...register,
      fields: register.fields.with(index, { ...field, reset, resetSource }),
    },
    assignment: { kind: "reset", value },
    ...notation,
  };
}

function fieldTrial(
  sheet: Sheet,
  register: Register,
  { field: index, key }: Box,
  text: string,
): Trial {
  const field = register.fields[index];
  if (!field) return { register };
  const others = register.fields.filter((one) => one !== field);
  const withField = (next: Partial<Field>, assignment: Assignment): Trial => ({
    register: { ...register, fields: register.fields.with(index, { ...field, ...next }) },
    assignment,
  });

  if (key === "field") {
    const parsed = parseName(text);
    if ("error" in parsed) return unset(register, parsed.error);
    const name = parsed.value;
    if (name === field.name) return { register };
    if (others.some((one) => one.name === name)) return unset(register, "Name in use");
    return withField({ name }, { kind: "name", name });
  }
  if (key === "bits") return bitsTrial(sheet, register, index, text);
  if (key === "reset") {
    if (text.trim() === "") return resetTrial(register, index, undefined);
    const parsed = parseNumber(text);
    if ("error" in parsed) return unset(register, parsed.error);
    return resetTrial(register, index, parsed.value, otherNotation(text, parsed.value));
  }
  if (key === "software") {
    if (text === field.software) return { register };
    return withField(
      { software: text, access: accessOf(text) },
      { kind: "software", from: field.software, to: text },
    );
  }
  if (text === field.hardware) return { register };
  return withField({ hardware: text }, { kind: "property", property: "hw", value: { word: text } });
}

/** The folders in a typed path. ` / ` parts it. A name can have a slash of its own, so a slash without spaces counts only alone. */
export function pathOf(text: string) {
  const parts = text.split(/\s+\/\s+/u);
  const names = parts.length > 1 ? parts : text.split("/");
  return names.map((name) => name.trim()).filter(Boolean);
}

function folderTrial(sheet: Sheet, register: Register, text: string): Trial {
  if (text.trim() === (sheet.group(register.node) ?? "")) return { register };
  return { register, assignment: { kind: "folder", path: pathOf(text) } };
}

export function bitsIn(word: bigint, { msb, lsb }: Bits) {
  return (word >> BigInt(lsb)) & largest(msb - lsb + 1);
}

/** A whole value, or the bits of one field in it. */
export function decodeTrial(
  register: Register,
  { width, word }: { readonly width: number; readonly word: bigint },
  box: Box,
  text: string,
): Trial {
  const parsed = parseNumber(text, box.key === "word" ? "hex" : "any");
  if ("error" in parsed) return unset(register, parsed.error);
  const { value } = parsed;
  if (box.key === "word") {
    if (value > largest(width)) return unset(register, `Max ${width} bits`);
    return { register, word: value, note: `${value} dec` };
  }
  const field = register.fields[box.field];
  if (!field) return { register };
  const most = largest(field.msb - field.lsb + 1);
  if (value > most) return unset(register, `Max ${hexOf(most)}`);
  const place = BigInt(field.lsb);
  const others = word & ~(most << place);
  return { register, word: others | (value << place), note: otherNotation(text, value) };
}

/** What a text in a box means for the register. The library has the last word on it. */
export function trialOf(sheet: Sheet, register: Register, box: Box, text: string): Trial {
  if (box.key === "name") return nameTrial(sheet, register, text);
  if (box.key === "address") return finish(addressTrial(sheet, register, text));
  if (box.key === "folder") return folderTrial(sheet, register, text);
  if (box.key === "displayName" || box.key === "desc") {
    const property = box.key === "displayName" ? "name" : "desc";
    const before = sheet.settings({ node: register.node, field: box.field }).get(property) ?? "";
    if (text === before) return { register };
    const value = text === "" ? undefined : { text };
    return { register, assignment: { kind: "property", property, value } };
  }
  return fieldTrial(sheet, register, box, text);
}
