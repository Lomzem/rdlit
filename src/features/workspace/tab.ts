import { Effect, Option } from "effect";
import type { DocumentId } from "#features/documents";

const KEY = "document";
const LEFT = "left";

/** Only a browser that keeps no data for the site refuses, and then it stores no document either. */
function attempt<A>(run: () => A) {
  return Option.getOrUndefined(Effect.runSync(Effect.option(Effect.try(run))));
}

/** The document that this tab had before a reload, and whether the tab ended without a crash. */
export function remembered() {
  const id = attempt(() => sessionStorage.getItem(KEY));
  const hasLeft = attempt(() => sessionStorage.getItem(LEFT)) === id;
  attempt(() => sessionStorage.removeItem(LEFT));
  addEventListener("pagehide", () => {
    attempt(() => sessionStorage.setItem(LEFT, sessionStorage.getItem(KEY) ?? ""));
  });
  return id ? { id, hasLeft } : undefined;
}

export function remember(id: DocumentId) {
  attempt(() => sessionStorage.setItem(KEY, id));
}

export function forget() {
  attempt(() => sessionStorage.removeItem(KEY));
}
