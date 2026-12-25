import { Effect } from "effect";
import { editableOf, open } from "#features/documents";

/** A document in memory, because there is no storage outside a browser. */
export function documentOf(text: string) {
  return Effect.map(open(new File([text], "test.rdl")), editableOf);
}
