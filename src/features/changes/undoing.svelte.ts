import type { ChangedRow, Comparison, Reverting, Settle } from "#features/compile";
import type { Review } from "./review.svelte.ts";

export interface UndoingHost {
  readonly comparison: () => Comparison | undefined;
  readonly review: Review;
  /** Whether the text takes edits and has no errors, which could be in the way. */
  readonly canRevert: () => boolean;
  /** Gives `false` if the text does not have the declaration any more. */
  readonly revert: (reverting: Reverting, settle: Settle) => boolean;
}

interface Refusal {
  /** The row that has the difference. */
  readonly key: string;
  readonly words: readonly string[];
}

/** Takes differences back, one at a time. Each one is a step of undo. */
export class Undoing {
  readonly #host: UndoingHost;
  #refusal = $state.raw<Refusal>();
  isBusy = $state(false);

  constructor(host: UndoingHost) {
    this.#host = host;
  }

  /** Why the last one was not possible, while its row is open. */
  readonly refusal = $derived.by(() => {
    const refusal = this.#refusal;
    const row = refusal ? (this.#host.comparison()?.find(refusal.key) ?? -1) : -1;
    return row >= 0 && this.#host.review.openRow === row ? refusal?.words : undefined;
  });

  /** Whether the difference has a way back. */
  has(row: number, difference: number) {
    return (
      this.#host.canRevert() && this.#host.comparison()?.revertOf(row, difference) !== undefined
    );
  }

  forget() {
    this.#refusal = undefined;
  }

  /** Takes back the first difference of the open row that has a way back. */
  revertFirst() {
    const row = this.#host.review.openRow;
    const { length = 0 } = this.#host.comparison()?.row(row).differences ?? {};
    const index = Array.from({ length }, (_, at) => at).find((at) => this.has(row, at));
    if (row >= 0 && index !== undefined) this.revert(row, index);
  }

  revert(row: number, index: number) {
    const { comparison, review } = this.#host;
    const before = comparison();
    const reverting = before?.revertOf(row, index);
    if (!before || !reverting || this.isBusy || !this.#host.canRevert()) return;
    const [key, changed] = [before.key(row), before.row(row)];
    const difference = changed.differences[index];
    const field = difference && before.fieldOf(changed, difference);
    const label = `Revert ${field?.name ?? changed.name} ${difference?.label}`;
    const refuse = (reason: string) => (this.#refusal = { key, words: [label, "·", reason] });
    this.forget();
    this.isBusy = true;
    const isAsked = this.#host.revert(reverting, (ending) => {
      this.isBusy = false;
      if (ending.how === "refused") refuse(ending.reason);
      if (ending.how === "done") void this.#follow(changed, index, review.list.placeOf(row));
    });
    if (isAsked) return;
    this.isBusy = false;
    refuse("Source changed");
  }

  /** A register that gets its old name stays open. */
  #follow({ name, differences }: ChangedRow, index: number, place: number) {
    const { review } = this.#host;
    const difference = differences[index];
    if (difference?.label === "Name" && difference.after < 0) {
      const around = name.slice(0, name.length - difference.now.length);
      review.rename(name, around + difference.old);
    }
    return review.settle(place);
  }
}
