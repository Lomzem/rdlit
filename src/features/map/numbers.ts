import type { Field } from "#features/compile";

export function hex(value: bigint, digits = 0) {
  return `0x${value.toString(16).toUpperCase().padStart(digits, "0")}`;
}

/** `[1][2]` for element 5 of `[2][3]`. The last index changes first. */
export function elementOf(dimensions: string, element: number) {
  let rest = element;
  const sizes = (dimensions.match(/\d+/gu) ?? []).map(Number).toReversed();
  const indices = sizes.map((size) => {
    const index = rest % size;
    rest = Math.floor(rest / size);
    return `[${index}]`;
  });
  return indices.toReversed().join("");
}

/** The compiler that differs, and what it does. */
export function otherFact(fact: string) {
  return `systemrdl-compiler ${fact}`;
}

const UNSET = "—";

export function resetOf({ reset, resetSource }: Pick<Field, "reset" | "resetSource">) {
  return reset === undefined ? resetSource || UNSET : hex(reset);
}

/** A value of a field as its box shows it. */
export function valueText(field: Field, property: string) {
  if (property === "reset") return resetOf(field);
  if (property === "bits") return field.bits;
  return property === "sw" ? field.software : field.hardware;
}

function maskValue({ msb, lsb }: Pick<Field, "msb" | "lsb">) {
  return ((1n << BigInt(msb - lsb + 1)) - 1n) << BigInt(lsb);
}

export function maskOf(field: Pick<Field, "msb" | "lsb">, width: number) {
  return hex(maskValue(field), width / 4);
}

/** The register after a reset. A field without a reset counts as zero. */
export function resetValue(fields: readonly Field[]) {
  return fields.reduce((word, { reset, lsb }) => word | ((reset ?? 0n) << BigInt(lsb)), 0n);
}

/** The register after a reset, if every field has a reset. */
export function resetWord(fields: readonly Field[], width: number) {
  const isKnown = fields.every(({ reset }) => reset !== undefined);
  return isKnown ? hex(resetValue(fields), width / 4) : UNSET;
}
