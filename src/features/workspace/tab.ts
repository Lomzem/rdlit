import { Effect, Option } from "effect";
import type { DocumentId } from "#features/documents";

const KEY = "document";

/**
 * The document that this tab had before a reload. Only a browser that keeps no data for the site
 * refuses, and then it stores no document either.
 */
export function remembered() {
  const read = Effect.try(() => sessionStorage.getItem(KEY));
  return Option.getOrUndefined(Effect.runSync(Effect.option(read)));
}

export function remember(id: DocumentId) {
  Effect.runSync(Effect.ignore(Effect.try(() => sessionStorage.setItem(KEY, id))));
}
