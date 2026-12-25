import { startEngine } from "./engine.ts";
import { format } from "./format.ts";
import type { Range } from "./touched.ts";

export interface Request {
  readonly module: WebAssembly.Module;
  readonly text: string;
  readonly ranges?: readonly Range[];
  readonly indent?: number;
}

addEventListener("message", ({ data: { module, text, ranges, indent } }: MessageEvent<Request>) =>
  postMessage(format(startEngine(module), text, ranges, indent)),
);
