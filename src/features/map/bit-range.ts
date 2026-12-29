import type { Bits } from "#features/compile";

function bit(part: string) {
  return part.trim() === "" ? NaN : Number(part);
}

export function endpoints(text: string): Bits {
  const [msb = "", lsb = msb] = text.split(":");
  return { msb: bit(msb), lsb: bit(lsb) };
}

export function slideTo(bits: Bits, end: keyof Bits, value: number, width: number, msb0: boolean) {
  const other = bits[end === "msb" ? "lsb" : "msb"];
  if (!(other >= 0 && other < width)) return value;
  const lowerNumber = (end === "msb") === msb0;
  return lowerNumber ? Math.min(value, other) : Math.max(value, other);
}
