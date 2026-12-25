import { Effect } from "effect";
import * as format from "#features/format";

function outcome(changes: ReturnType<typeof format.formatAll>) {
  return Effect.runPromise(
    Effect.match(changes, { onFailure: ({ reason }) => reason, onSuccess: (list) => list }),
  );
}

export const harness = {
  all: (text: string) => outcome(format.formatAll(text)),
  touched: (text: string, ranges: readonly format.Range[]) =>
    outcome(format.formatTouched(text, ranges)),
};

declare global {
  var formatter: typeof harness;
}
