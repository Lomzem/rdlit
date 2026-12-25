import {
  accessOf,
  bitsText,
  type Bits,
  type Field,
  type MapEdit,
  type Sheet,
} from "#features/compile";
import { addressText, hexOf, largest, parseBits, parseName, parseNumber } from "./numbers.ts";

/** A register as the form shows it. With a draft, it has the values that a commit would give it. */
export interface Register {
  readonly node: number;
  readonly name: string;
  /** With the elements of the containers that are open. */
  readonly address: bigint;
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
  const parent = sheet.parent(node);
  const siblings: number[] = [];
  const end = parent < 0 ? sheet.size : sheet.end(parent);
  for (let at = parent + 1; at < end; at = sheet.end(at)) if (at !== node) siblings.push(at);
  return siblings;
}

function extentOf(sheet: Sheet, node: number) {
  return sheet.stride(node) * BigInt(sheet.count(node));
}

/** The register or container that has one of these bytes, except `node`. */
export function ownerOf(sheet: Sheet, node: number, address: bigint) {
  const size = extentOf(sheet, node);
  const overlaps = (other: number, start: bigint) =>
    sheet.address(other) < start + size && start < sheet.address(other) + extentOf(sheet, other);
  // Two registers may share an address in the source, for example one to read and one to write.
  return siblingsOf(sheet, node).find(
    (other) => overlaps(other, address) && !overlaps(other, sheet.address(node)),
  );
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

function addressTrial(sheet: Sheet, register: Register, text: string): Trial {
  const { node } = register;
  const parsed = parseNumber(text, "hex");
  if ("error" in parsed) return unset(register, parsed.error);
  const address = parsed.value;
  if (address === register.address) return { register };
  const bytes = BigInt(sheet.width(node) / 8);
  if (address % bytes !== 0n) return unset(register, `Align to ${bytes} bytes`);
  const absolute = sheet.address(node) + address - register.address;
  const offset = absolute - sheet.address(sheet.parent(node));
  if (offset < 0n) return unset(register, `Min ${addressText(address - offset)}`);
  if (absolute + extentOf(sheet, node) > 1n << 64n) return unset(register, "Max 64 bits");
  const note = addressText(address);
  const owner = ownerOf(sheet, node, absolute);
  if (owner !== undefined) return { register, error: "In use", takenAddress: address };
  return { register: { ...register, address }, note, assignment: { kind: "offset", offset } };
}

function isShared(one: Field, other: Field) {
  const [first, second] = [one.software, other.software];
  return (first === "r" && second === "w") || (first === "w" && second === "r");
}

/** The bits with their numbers in the text, and counted from the least significant one. */
function bitsTrial(
  { sheet, node }: { sheet: Sheet; node: number },
  field: Field,
  others: readonly Field[],
  text: string,
): { readonly error: string } | { readonly written: Bits; readonly place: Bits } {
  const parsed = parseBits(text, sheet.isMsb0(node));
  if ("error" in parsed) return parsed;
  const width = sheet.width(node);
  const place = sheet.numbered(node, parsed.value);
  const { msb, lsb } = place;
  if (Math.max(parsed.value.msb, parsed.value.lsb) >= width)
    return { error: `Max bit ${width - 1}` };
  const other = others.find((one) => one.lsb <= msb && lsb <= one.msb && !isShared(one, field));
  if (other) return { error: `Overlaps ${other.name}` };
  const most = largest(msb - lsb + 1);
  if (field.reset !== undefined && field.reset > most) {
    return { error: `Reset exceeds ${hexOf(most)}` };
  }
  return { written: parsed.value, place };
}

/** The number in the notation that the user did not type. */
function otherNotation(text: string, value: bigint) {
  return /0x|'h/iu.test(text) ? `${value} dec` : hexOf(value);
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
  const withField = (next: Partial<Field>, assignment: Assignment, note?: string): Trial => ({
    register: { ...register, fields: register.fields.with(index, { ...field, ...next }) },
    assignment,
    ...(note !== undefined && { note }),
  });

  if (key === "field") {
    const parsed = parseName(text);
    if ("error" in parsed) return unset(register, parsed.error);
    const name = parsed.value;
    if (name === field.name) return { register };
    if (others.some((one) => one.name === name)) return unset(register, "Name in use");
    return withField({ name }, { kind: "name", name });
  }
  if (key === "bits") {
    const trial = bitsTrial({ sheet, node: register.node }, field, others, text);
    if ("error" in trial) return unset(register, trial.error);
    const { written, place } = trial;
    if (place.msb === field.msb && place.lsb === field.lsb) return { register };
    return withField(
      { ...place, bits: bitsText(written) },
      { kind: "bits", from: sheet.numbered(register.node, field), to: written },
    );
  }
  if (key === "reset") {
    if (text.trim() === "") {
      if (field.reset === undefined && field.resetSource === "") return { register };
      return withField({ reset: undefined, resetSource: "" }, { kind: "reset", value: undefined });
    }
    const parsed = parseNumber(text);
    if ("error" in parsed) return unset(register, parsed.error);
    const { value } = parsed;
    const most = largest(field.msb - field.lsb + 1);
    if (value > most) return unset(register, `Max ${hexOf(most)}`);
    const note = otherNotation(text, value);
    if (value === field.reset) return { register, note };
    return withField({ reset: value, resetSource: "" }, { kind: "reset", value }, note);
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

/** ` / ` parts a path. A name can have a slash of its own, so a slash without spaces counts only alone. */
function pathOf(text: string) {
  const parts = text.split(/\s+\/\s+/u);
  const names = parts.length > 1 ? parts : text.split("/");
  return names.map((name) => name.trim()).filter(Boolean);
}

function folderTrial(sheet: Sheet, register: Register, text: string): Trial {
  const path = pathOf(text);
  if (text.trim() === sheet.folder(register.node)) return { register };
  return { register, assignment: { kind: "folder", path } };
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
  if (box.key === "address") return addressTrial(sheet, register, text);
  if (box.key === "folder") return folderTrial(sheet, register, text);
  if (box.key === "desc") {
    const { node } = register;
    const before = sheet.settings({ node, field: box.field }).get("desc") ?? "";
    if (text === before) return { register };
    const value = text === "" ? undefined : { text };
    return { register, assignment: { kind: "property", property: "desc", value } };
  }
  return fieldTrial(sheet, register, box, text);
}
