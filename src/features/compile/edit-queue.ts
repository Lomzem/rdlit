import { Data, Deferred, Effect } from "effect";
import type { Change } from "#features/documents";
import type { MapEdit, Revert } from "./edits.ts";
import { moved } from "./drift.ts";

/** How the edits left the queue. Only `done` changed the text. A refusal has a short reason. */
export type Ending =
  /** The count tells how many assignments went with what the edits deleted. */
  | { readonly how: "done"; readonly assignments: number }
  | { readonly how: "dropped" }
  | { readonly how: "refused"; readonly reason: string };

export type Settle = (ending: Ending) => void;

/** The text cannot have an edit that the user made. The reason is short. */
export class EditRefused extends Data.TaggedError("EditRefused")<{ readonly reason: string }> {}

export interface Pending {
  readonly edits: readonly (MapEdit | Revert)[];
  readonly settle: Settle;
}

function follow<Edit extends MapEdit | Revert>(edit: Edit, changes: readonly Change[]) {
  if (!edit.at) return edit;
  const own = moved(edit.at.own, changes);
  const type = moved(edit.at.type, changes);
  const user = moved(edit.at.user, changes);
  if (!own || !type || !user) return undefined;
  const at = { ...edit.at, own, type, user };
  if (edit.kind !== "reset" || typeof edit.value !== "object") return { ...edit, at };
  const { definition: from, type: name } = edit.value;
  const symbol = moved({ from, to: from + name.length }, changes);
  return symbol && { ...edit, at, value: { ...edit.value, definition: symbol.from } };
}

interface Entry {
  readonly id: number;
  pending: Pending;
  readonly end: Deferred.Deferred<void, EditRefused>;
}

/**
 * The edits of the map that the text does not have yet, in the order of the user. It is the only
 * place that knows them, so what takes one back does not have to ask who made it.
 */
export class EditQueue {
  #entries: readonly Entry[] = [];
  #nextId = 0;
  readonly #onchange: () => void;

  /** Calls the listener when an edit comes, and before the owner hears that it left. */
  constructor(onchange: () => void) {
    this.#onchange = onchange;
  }

  /** Ends when each of the edits that wait now has ended. Fails if one of them was refused. */
  readonly ended = Effect.suspend(() =>
    Effect.forEach(this.#entries, ({ end }) => Deferred.await(end), { discard: true }),
  );

  get isEmpty() {
    return this.#entries.length === 0;
  }

  /** The edits to prepare now, with their places in the current text. */
  get first() {
    return this.#entries[0];
  }

  add(pending: Pending) {
    const id = this.#nextId++;
    this.#entries = [...this.#entries, { id, pending, end: Deferred.makeUnsafe() }];
    this.#onchange();
    return id;
  }

  /**
   * Takes the edits out, so that they do not follow the change that they make. The function that it
   * gives back tells the owner how they ended. There is none if they have ended already.
   */
  take(id: number): Settle | undefined {
    const entry = this.#entries.find((one) => one.id === id);
    if (!entry) return undefined;
    this.#entries = this.#entries.filter((one) => one !== entry);
    this.#onchange();
    return (ending) => {
      entry.pending.settle(ending);
      const isRefused = ending.how === "refused";
      Deferred.doneUnsafe(entry.end, isRefused ? new EditRefused(ending) : Effect.void);
    };
  }

  /** Gives `false` if the edits have ended already. */
  end(id: number, ending: Ending) {
    const settle = this.take(id);
    settle?.(ending);
    return settle !== undefined;
  }

  dropLast() {
    const last = this.#entries.at(-1);
    return last !== undefined && this.end(last.id, { how: "dropped" });
  }

  refuseAll(reason: string) {
    for (const { id } of this.#entries) this.end(id, { how: "refused", reason });
  }

  /** The places follow the text. An edit without a place cannot be done any more. */
  follow(changes: readonly Change[]) {
    for (const entry of this.#entries) {
      const { edits } = entry.pending;
      const kept = edits.flatMap((edit) => follow(edit, changes) ?? []);
      if (kept.length < edits.length) {
        this.end(entry.id, { how: "refused", reason: "Source changed" });
      } else entry.pending = { ...entry.pending, edits: kept };
    }
  }
}
