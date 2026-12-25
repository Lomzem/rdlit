import { Effect, Option, Schema } from "effect";
import type { DocumentId } from "#features/documents";
import type { Thumbnail } from "#features/map";

const PREFIX = "thumbnail:";

const Block = Schema.Tuple([Schema.Number, Schema.Number, Schema.Boolean]);
const Stored = Schema.fromJsonString(
  Schema.Struct({
    registers: Schema.Number,
    bars: Schema.Array(
      Schema.Struct({ bits: Schema.optional(Schema.String), blocks: Schema.Array(Block) }),
    ),
  }),
);

/** The pictures only help to find a file, so a browser that refuses the storage costs nothing. */
function attempt<A>(run: () => A) {
  return Option.getOrUndefined(Effect.runSync(Effect.option(Effect.try(run))));
}

export function keepThumbnail(id: DocumentId, thumbnail: Thumbnail) {
  attempt(() => localStorage.setItem(PREFIX + id, JSON.stringify(thumbnail)));
}

export function thumbnailFor(id: DocumentId): Thumbnail | undefined {
  const text = attempt(() => localStorage.getItem(PREFIX + id));
  return Option.getOrUndefined(Schema.decodeUnknownOption(Stored)(text));
}

/** Forgets the pictures of the documents that are gone. */
export function sweepThumbnails(known: ReadonlySet<string>) {
  attempt(() => {
    const keys = Object.keys(localStorage).filter((key) => key.startsWith(PREFIX));
    for (const key of keys) if (!known.has(key.slice(PREFIX.length))) localStorage.removeItem(key);
  });
}
