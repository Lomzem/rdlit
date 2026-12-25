import { startReader, type Request } from "./reader.ts";

const read = startReader();

addEventListener("message", ({ data }: MessageEvent<Request>) => {
  const answer = read(data);
  const buffers = Object.values(answer.columns ?? {}).flatMap((column: unknown) =>
    ArrayBuffer.isView(column) && column.buffer instanceof ArrayBuffer ? [column.buffer] : [],
  );
  postMessage(answer, { transfer: buffers });
});
