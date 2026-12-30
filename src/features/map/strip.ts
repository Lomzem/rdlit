import type { Field } from "#features/compile";

const WORD = 32;

/** The bit numbers above the columns of a strip: 31 to 0, or 0 to 31 with `msb0`. */
export interface Numbers {
  readonly first: number;
  readonly step: 1 | -1;
}

export function numbersOf(msb0: boolean): Numbers {
  return msb0 ? { first: 0, step: 1 } : { first: WORD - 1, step: -1 };
}

/** One strip of bits. A register with more than 32 bits has several, with the high bits first. */
export interface Word {
  /** Its least significant bit, counted from the one of the register. */
  readonly low: number;
  /** The number of bits that the register has here. */
  readonly bits: number;
  /** The column of its most significant bit. A strip is short at the end with the high numbers. */
  readonly column: number;
  readonly numbers: Numbers;
}

export interface Block {
  /** The place of the field in the register. */
  readonly field: number;
  /** From 1 to 32. */
  readonly column: number;
  readonly bits: number;
}

export function wordsOf(width: number, msb0: boolean): readonly Word[] {
  const count = Math.max(1, Math.ceil(width / WORD));
  const { first, step } = numbersOf(msb0);
  return Array.from({ length: count }, (_, index) => {
    // The strip that starts at a multiple of 32 in the numbers of the text.
    const start = (msb0 ? index : count - 1 - index) * WORD;
    const bits = Math.min(WORD, width - start);
    return {
      low: msb0 ? width - start - bits : start,
      bits,
      column: msb0 ? 1 : WORD - bits + 1,
      numbers: { first: start + first, step },
    };
  });
}

/** With no shared ruler, only ordinary 32-bit registers can omit their numbers. */
export function needsNumbers(
  { numbers }: Word,
  map: { readonly msb0: boolean },
  localWidth?: number,
) {
  if (localWidth !== undefined) return localWidth !== WORD || numbers.step === 1;
  return numbers.first !== numbersOf(map.msb0).first;
}

export function blocksOf(
  fields: readonly Pick<Field, "msb" | "lsb">[],
  { low, bits, column }: Word,
): readonly Block[] {
  return fields.flatMap(({ msb, lsb }, field) => {
    const [first, last] = [Math.min(msb - low, bits - 1), Math.max(lsb - low, 0)];
    return first < last
      ? []
      : [{ field, column: column + bits - 1 - first, bits: first - last + 1 }];
  });
}

/** The distance between the bit numbers that have room, for bits of this width. */
export function rulerStep(pixelsPerBit: number) {
  if (pixelsPerBit >= 18) return 1;
  return pixelsPerBit >= 6 ? 4 : 8;
}

export function hasNumber(bit: number, step: number) {
  return bit % step === 0 || bit % WORD === WORD - 1;
}

const ELLIPSIS = "…";

type Measure = (text: string) => number;

/** The longest start of `text` that fits with `end`, or `undefined` below `least` characters. */
function longestStart(text: string, end: string, least: number, room: number, measure: Measure) {
  let [low, high] = [least, text.length];
  if (measure(text.slice(0, low) + end) > room) return undefined;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (measure(text.slice(0, middle) + end) <= room) low = middle;
    else high = middle - 1;
  }
  return text.slice(0, low);
}

/** The name of a register. It keeps its last characters, which tell similar names apart. */
export function shortName(name: string, room: number, measure: Measure) {
  if (measure(name) < room) return name;
  const tail = name.slice(-Math.max(1, Math.min(8, Math.floor(room / 16))));
  const end = ELLIPSIS + tail;
  return (longestStart(name.slice(0, -tail.length), end, 0, room, measure) ?? "") + end;
}

/** The name of an open register, as long as it stands alone. Its two ends have equal lengths. */
export function balancedName(name: string, room: number, measure: Measure) {
  if (measure(name) <= room) return name;
  const shortened = (kept: number) => {
    const start = name.slice(0, Math.ceil(kept / 2)).replace(/_+$/u, "");
    const end = name.slice(name.length - Math.floor(kept / 2)).replace(/^_+/u, "");
    return start + ELLIPSIS + end;
  };
  let kept = name.length - 1;
  while (kept > 2 && measure(shortened(kept)) > room) kept -= 1;
  return shortened(kept);
}

const LABEL_MARGINS = 8;

/** The name of a field in its bits, or nothing if fewer than three characters fit. */
export function fieldLabel(name: string, room: number, measure: Measure) {
  const available = room - LABEL_MARGINS;
  if (measure(name) <= available) return name;
  const end = ELLIPSIS + name.slice(-3);
  if (name.length < 7) return "";
  const start = longestStart(name.slice(0, -4), end, 3, available, measure);
  return start === undefined ? "" : start + end;
}
