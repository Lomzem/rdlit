import { normalizeEndings } from "./layout.ts";

export type Refusal = "syntax" | "unsafe";

/** Formats a whole text. The result has LF endings. */
export type Engine = (text: string) => { readonly formatted: string } | Refusal;

interface Exports {
  readonly memory: WebAssembly.Memory;
  readonly allocate: (length: number) => number;
  readonly format: (text: number, length: number) => bigint;
}

const REFUSALS = new Map<bigint, Refusal>([
  [0n, "syntax"],
  [1n, "unsafe"],
]);

function isEngine(exports: object): exports is Exports {
  return "memory" in exports && "allocate" in exports && "format" in exports;
}

/** The engine never frees its memory, so use it for one request. */
export function startEngine(module: WebAssembly.Module): Engine {
  const { exports } = new WebAssembly.Instance(module);
  if (!isEngine(exports)) return () => "unsafe";
  const { memory, allocate, format } = exports;
  return (text) => {
    const bytes = new TextEncoder().encode(normalizeEndings(text));
    const address = allocate(bytes.length) >>> 0;
    new Uint8Array(memory.buffer).set(bytes, address);
    const result = BigInt.asUintN(64, format(address, bytes.length));
    const refusal = REFUSALS.get(result);
    if (refusal) return refusal;
    const [start, length] = [Number(result >> 32n), Number(result & 0xffff_ffffn)];
    const formatted = new Uint8Array(memory.buffer, start, length);
    return { formatted: new TextDecoder("utf-8", { ignoreBOM: true }).decode(formatted) };
  };
}
