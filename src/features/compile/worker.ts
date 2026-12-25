import { previewOf, startReader, type PreviewRequest, type Request } from "./reader.ts";

const reader = startReader();

function buffersIn(value: unknown): readonly ArrayBuffer[] {
  if (ArrayBuffer.isView(value)) return value.buffer instanceof ArrayBuffer ? [value.buffer] : [];
  return typeof value === "object" && value ? Object.values(value).flatMap(buffersIn) : [];
}

addEventListener("message", ({ data }: MessageEvent<Request | PreviewRequest>) => {
  if ("declaration" in data) {
    postMessage(previewOf(data));
    return;
  }
  const answer = reader.answer(data);
  postMessage(answer, { transfer: [...buffersIn(answer)] });
});
