import { answer, type Request } from "./answer.ts";

addEventListener("message", ({ data }: MessageEvent<Request>) => postMessage(answer(data)));
