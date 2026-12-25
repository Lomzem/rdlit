import { Effect } from "effect";
import { formatAll, formatTouched, type Range } from "#features/format";

function outcome(changes: ReturnType<typeof formatAll>) {
  return Effect.runPromise(
    Effect.match(changes, { onFailure: ({ reason }) => reason, onSuccess: (list) => list }),
  );
}

export const harness = {
  all: (text: string) => outcome(formatAll(text)),
  touched: (text: string, ranges: readonly Range[]) => outcome(formatTouched(text, ranges)),
};

declare global {
  var formatter: typeof harness;
}
