import type { Bits } from "#features/compile";
import { hexOf } from "#lib/hex.ts";

/** What a user typed, or the one fact that is wrong with it. */
export type Parsed<T> = { readonly value: T } | { readonly error: string };

/** At least eight digits, in groups of four. */
export function addressText(address: bigint) {
  const digits = address.toString(16).toUpperCase().padStart(8, "0");
  return `0x${digits.replaceAll(/(?<=[\dA-F])(?=(?:[\dA-F]{4})+$)/gu, "_")}`;
}

export function largest(bits: number) {
  return (1n << BigInt(bits)) - 1n;
}

const MOST_BITS = 64;

/** Reads `31`, `0x1F`, `8'h1F` and, if only hex is possible, `1F`. Spaces and `_` have no meaning. */
export function parseNumber(typed: string, radix: "any" | "hex" = "any"): Parsed<bigint> {
  const text = typed.replaceAll(/[_\s]/gu, "");
  const [, size, sized] = /^(\d+)'h([\da-f]+)$/iu.exec(text) ?? [];
  if (size !== undefined) {
    const bits = Number(size);
    if (bits < 1 || bits > MOST_BITS) return { error: `Width 1–${MOST_BITS}` };
    const value = BigInt(`0x${sized}`);
    return value > largest(bits) ? { error: `Max ${hexOf(largest(bits))}` } : { value };
  }
  const isHex = radix === "hex" || /^0x/iu.test(text);
  const digits = text.replace(/^0x/iu, "");
  if (!(isHex ? /^[\da-f]+$/iu : /^\d+$/u).test(digits)) {
    return { error: radix === "hex" ? "Hex digits" : "Decimal or 0x hex" };
  }
  return { value: BigInt(isHex ? `0x${digits}` : digits) };
}

/** Reads `7:0`, or `0:7` for a register that counts from the most significant bit. */
export function parseBits(typed: string, isMsb0: boolean): Parsed<Bits> {
  const [, high = "", low = high] = /^\s*(\d{1,6})\s*(?::\s*(\d{1,6})\s*)?$/u.exec(typed) ?? [];
  if (high === "") return { error: "MSB:LSB" };
  const [msb, lsb] = [Number(high), Number(low)];
  if (isMsb0) return msb > lsb ? { error: "MSB ≤ LSB" } : { value: { msb, lsb } };
  return msb < lsb ? { error: "MSB ≥ LSB" } : { value: { msb, lsb } };
}

const RESERVED = new Set(
  (
    "addrmap regfile reg field mem signal property enum struct abstract constraint external " +
    "internal alias default unsigned posedge negedge bothedge level nonsticky all component type " +
    "boolean bit longint number string ref accesstype addressingtype onreadtype onwritetype " +
    "precedencetype encode true false hw sw this inside alternate byte int real shortint " +
    "shortreal signed with within componentwidth r w na rw wr rw1 w1 rclr rset ruser woset woclr " +
    "wot wzs wzc wzt wclr wset wuser compact regalign fullalign"
  ).split(" "),
);

export function parseName(typed: string): Parsed<string> {
  const value = typed.trim();
  if (value === "") return { error: "Name required" };
  if (!/^[A-Za-z_]/u.test(value)) return { error: "Letter or _ first" };
  if (!/^\w+$/u.test(value)) return { error: "Letters, digits or _" };
  return RESERVED.has(value) ? { error: "Reserved word" } : { value };
}
