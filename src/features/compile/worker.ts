import { previewOf, startReader, type PreviewRequest, type Request } from "./reader.ts";

const reader = startReader();

addEventListener("message", ({ data }: MessageEvent<Request | PreviewRequest>) => {
  if ("declaration" in data) {
    postMessage(previewOf(data));
    return;
  }
  const answer = reader.answer(data);
  const columns = "columns" in answer ? answer.columns : undefined;
  const buffers = Object.values(columns ?? {}).flatMap((column: unknown) =>
    ArrayBuffer.isView(column) && column.buffer instanceof ArrayBuffer ? [column.buffer] : [],
  );
  postMessage(answer, { transfer: buffers });
});
