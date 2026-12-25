import { Result } from "effect";
import { Unzlib, unzlibSync } from "fflate/browser";
import { MAX_BYTES } from "../text.ts";

export interface GitObject {
  readonly type: string;
  readonly content: Uint8Array<ArrayBuffer>;
}

/** Deflate makes at most this many bytes from one: https://zlib.net/zlib_tech.html */
const MOST = 1032;
/** Each step can make up to 4 MiB, which a wrong size does not stop. */
const CHUNK = 4096;
/** `fflate` does not tell where an object ends, and keeps all input after the end. */
const MAX_IDLE = 2 ** 20;
const HEADER = /^(commit|tree|blob|tag) (\d{1,15})\0/u;
const MAX_HEADER = 32;

/** The first bytes of the object in `packed`, and how many it has at least. */
function startOf(packed: Uint8Array, size: number) {
  const content = new Uint8Array(size);
  let made = 0;
  let idle = 0;
  const stream = new Unzlib((part) => {
    if (part.length > 0) idle = 0;
    content.set(part.subarray(0, Math.max(0, size - made)), made);
    made += part.length;
  });
  for (let at = 0; at < packed.length; at += CHUNK) {
    idle += CHUNK;
    stream.push(packed.subarray(at, at + CHUNK));
    if (made >= size || idle > MAX_IDLE) break;
  }
  return { content, made };
}

/**
 * The object if the first step holds all of it. Most objects are this small, and `Unzlib` takes
 * some 400 KiB of memory for each.
 */
function smallIn(packed: Uint8Array, size: number) {
  const out = new Uint8Array(size + 1);
  const content = Result.try(() => unzlibSync(packed.subarray(0, CHUNK), { out }));
  return Result.isSuccess(content) && content.success.length === size
    ? out.subarray(0, size)
    : undefined;
}

/** The first object in `packed`, or undefined if it does not have this size. */
export function inflate(packed: Uint8Array, size: number) {
  if (size > packed.length * MOST) return undefined;
  const small = size < CHUNK ? smallIn(packed, size) : undefined;
  if (small) return small;
  const { content, made } = startOf(packed, size);
  return made === size ? content : undefined;
}

/** The object in a loose file, or why there is none. It makes no more than the header tells. */
export function inflateLoose(packed: Uint8Array): GitObject | "too-large" | "damaged" {
  const start = String.fromCharCode(...startOf(packed, MAX_HEADER).content);
  const [header, type, digits] = HEADER.exec(start) ?? [];
  if (header === undefined || type === undefined) return "damaged";
  const size = Number(digits);
  if (size > MAX_BYTES) return "too-large";
  const whole = inflate(packed, header.length + size);
  return whole ? { type, content: whole.subarray(header.length) } : "damaged";
}
