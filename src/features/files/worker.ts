import { hunksOf } from "./hunks.ts";

export interface Request {
  readonly mine: string;
  readonly theirs: string;
}

addEventListener("message", ({ data: { mine, theirs } }: MessageEvent<Request>) =>
  postMessage(hunksOf(mine, theirs)),
);
