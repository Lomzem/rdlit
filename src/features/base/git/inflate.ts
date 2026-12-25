import { Unzlib, unzlibSync } from "fflate/browser";
import { MAX_BYTES } from "../text.ts";

export interface GitObject {
  readonly type: string;
  readonly content: Uint8Array<ArrayBuffer>;
}

/** Deflate makes at most this many bytes from one: https://zlib.net/zlib_tech.html */
const MOST = 1032;
const CHUNK = 4096;
const HEADER = /^(commit|tree|blob|tag) (\d{1,15})\0/u;
const MAX_HEADER = 32;

/** The first object in `packed`, or undefined if it does not have this size. */
export function inflate(packed: Uint8Array, size: number) {
  if (size > packed.length * MOST) return undefined;
  // Nothing tells where the packed object ends, so this bounds the work for one with a wrong size.
  const input = packed.subarray(0, 2 * size + 1024);
  const content = unzlibSync(input, { out: new Uint8Array(size + 1) });
  return content.length === size ? content : undefined;
}

/** The object in a loose file, or why there is none. It makes no more than the header tells. */
export function inflateLoose(packed: Uint8Array): GitObject | "too-large" | "damaged" {
  let type = "";
  let headerSize = 0;
  let size = 0;
  let whole = new Uint8Array();
  let made = 0;
  const stream = new Unzlib((part) => {
    if (type === "") {
      const start = String.fromCharCode(...part.subarray(0, MAX_HEADER));
      const [header = "", name = "", digits = ""] = HEADER.exec(start) ?? [];
      [type, headerSize, size] = [name, header.length, Number(digits)];
      const wanted = headerSize + size;
      if (size <= MAX_BYTES && size <= packed.length * MOST) whole = new Uint8Array(wanted);
    }
    whole.set(part.subarray(0, whole.length - made), made);
    made += part.length;
  });
  for (let start = 0; start < packed.length && made <= whole.length; start += CHUNK) {
    stream.push(packed.subarray(start, start + CHUNK));
  }
  if (size > MAX_BYTES) return "too-large";
  if (type === "" || made !== headerSize + size) return "damaged";
  return { type, content: whole.subarray(headerSize) };
}
