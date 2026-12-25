import { Effect, Schema } from "effect";
import { NoBase } from "./errors.ts";
import { Repository } from "./git/repository.ts";
import { Call, type Reply, type Request } from "./protocol.ts";

const Open = Schema.Struct({
  folder: Schema.instanceOf(FileSystemDirectoryHandle),
  file: Schema.instanceOf(FileSystemFileHandle),
});

function answer(repository: Repository, request: Request): Effect.Effect<unknown, NoBase> {
  if (request.kind === "read") return repository.read(request.version);
  if (request.kind === "history") return repository.history(request.version, request.skip);
  return request.kind === "resolve" ? repository.resolve(request.version) : repository.versions;
}

function serve(repository: Repository, { data }: MessageEvent<unknown>) {
  const { id, request } = Schema.decodeUnknownSync(Call)(data);
  const reply = (result: typeof Reply.Type.result) => self.postMessage({ id, result });
  Effect.runFork(
    answer(repository, request).pipe(
      Effect.catchDefect(() => Effect.fail(new NoBase({ reason: "failed" }))),
      Effect.match({
        onSuccess: (value) => reply({ value }),
        onFailure: ({ reason }) => reply({ reason }),
      }),
    ),
  );
}

self.addEventListener(
  "message",
  ({ data }: MessageEvent<unknown>) => {
    const { folder, file } = Schema.decodeUnknownSync(Open)(data);
    const repository = new Repository(folder, file);
    self.addEventListener("message", (event: MessageEvent<unknown>) => serve(repository, event));
  },
  { once: true },
);
