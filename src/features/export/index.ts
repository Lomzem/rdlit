import { Data, Effect } from "effect";
import { askWorker } from "#lib/ask-worker.ts";
import type { Answer, Format, Request } from "./answer.ts";

export type { Format };

/** The reason is a short text for the user. */
export class NotExported extends Data.TaggedError("NotExported")<{ readonly reason: string }> {}

/** A large file takes some seconds, and no text a minute. */
const LIMIT = "1 minute";

/** The map of a text as a file. A map with a part missing is refused, because nobody would see it. */
export function exportMap(text: string, format: Format): Effect.Effect<Blob, NotExported> {
  const request: Request = { text, format };
  return askWorker<Answer>(
    () => new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }),
    request,
  ).pipe(
    Effect.mapError(() => new NotExported({ reason: "Compiler stopped" })),
    Effect.timeoutOrElse({
      duration: LIMIT,
      orElse: () => Effect.fail(new NotExported({ reason: "Took too long" })),
    }),
    Effect.flatMap((answer) =>
      "file" in answer
        ? Effect.succeed(answer.file)
        : Effect.fail(new NotExported({ reason: answer.refusal })),
    ),
  );
}
