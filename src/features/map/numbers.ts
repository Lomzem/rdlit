import type { Field } from "#features/compile";

export function hex(value: bigint, digits = 0) {
  return `0x${value.toString(16).toUpperCase().padStart(digits, "0")}`;
}

export function bitsOf({ msb, lsb }: Pick<Field, "msb" | "lsb">) {
  return msb === lsb ? String(msb) : `${msb}:${lsb}`;
}

const UNSET = "—";

export function resetOf({ reset }: Pick<Field, "reset">) {
  return reset === undefined ? UNSET : hex(reset);
}

function maskValue({ msb, lsb }: Pick<Field, "msb" | "lsb">) {
  return ((1n << BigInt(msb - lsb + 1)) - 1n) << BigInt(lsb);
}

export function maskOf(field: Pick<Field, "msb" | "lsb">, width: number) {
  return hex(maskValue(field), width / 4);
}

/** The register after a reset, if every field has a reset. */
export function resetWord(fields: readonly Field[], width: number) {
  let word = 0n;
  for (const { reset, lsb } of fields) {
    if (reset === undefined) return UNSET;
    word |= reset << BigInt(lsb);
  }
  return hex(word, width / 4);
}
