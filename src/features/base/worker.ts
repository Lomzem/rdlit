import { Effect, Fiber, Schema } from "effect";
import { NoBase } from "./errors.ts";
import { Repository } from "./git/repository.ts";
import { Call, type Reply, type Request } from "./protocol.ts";

const Open = Schema.Struct({
  folder: Schema.instanceOf(FileSystemDirectoryHandle),
  file: Schema.instanceOf(FileSystemFileHandle),
});

function answer(repository: Repository, request: Request): Effect.Effect<unknown, NoBase> {
  if (request.kind === "read") return repository.read(request.version);
  if (request.kind === "history") return repository.history(request.version, request.after);
  return request.kind === "resolve" ? repository.resolve(request.version) : repository.versions;
}

function serve(repository: Repository) {
  const running = new Map<number, Fiber.Fiber<void>>();
  return ({ data }: MessageEvent<unknown>) => {
    const { id, request } = Schema.decodeUnknownSync(Call)(data);
    if (request.kind === "cancel") {
      running.get(id)?.interruptUnsafe();
      return;
    }
    const reply = (result: typeof Reply.Type.result) => self.postMessage({ id, result });
    const fiber = Effect.runFork(
      answer(repository, request).pipe(
        Effect.catchDefect(() => Effect.fail(new NoBase({ reason: "failed" }))),
        Effect.match({
          onSuccess: (value) => reply({ value }),
          onFailure: ({ reason }) => reply({ reason }),
        }),
      ),
    );
    running.set(id, fiber);
    fiber.addObserver(() => running.delete(id));
  };
}

self.addEventListener(
  "message",
  ({ data }: MessageEvent<unknown>) => {
    const { folder, file } = Schema.decodeUnknownSync(Open)(data);
    self.addEventListener("message", serve(new Repository(folder, file)));
  },
  { once: true },
);
// The page then gets an error event and ends all questions, because it cannot know which one it was.
self.addEventListener("messageerror", () => reportError(new Error("A message did not arrive")));
