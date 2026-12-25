import { Data, Deferred, Effect } from "effect";
import type { Change } from "#features/documents";
import type { MapEdit } from "./edits.ts";
import { moved } from "./drift.ts";

/** Tells whether the text has the edits now. A refusal has a short reason, and changes nothing. */
export type Settle = (refusal: string | undefined) => void;

/** The text cannot have an edit that the user made. The reason is short. */
export class EditRefused extends Data.TaggedError("EditRefused")<{ readonly reason: string }> {}

export interface Pending {
  readonly edits: readonly MapEdit[];
  readonly settle: Settle;
}

function follow(edit: MapEdit, changes: readonly Change[]): MapEdit | undefined {
  if (!edit.at) return edit;
  const own = moved(edit.at.own, changes);
  const type = moved(edit.at.type, changes);
  const user = moved(edit.at.user, changes);
  return own && type && user && { ...edit, at: { ...edit.at, own, type, user } };
}

/** The edits of the map that the text does not have yet, in the order of the user. */
export class EditQueue {
  #entries: { readonly id: number; pending: Pending }[] = [];
  #nextId = 0;
  readonly #open = new Set<Deferred.Deferred<void, EditRefused>>();

  /** Ends when each of the edits that wait now has ended. Fails if one of them was refused. */
  readonly ended = Effect.suspend(() =>
    Effect.forEach([...this.#open], (end) => Deferred.await(end), { discard: true }),
  );

  get isEmpty() {
    return this.#entries.length === 0;
  }

  /** The edits to prepare now, with their places in the current text. */
  get first() {
    return this.#entries[0];
  }

  /** The function that it gives back drops the edits, and says whether they still waited. */
  add({ edits, settle }: Pending) {
    const id = this.#nextId++;
    const end = Deferred.makeUnsafe<void, EditRefused>();
    const finish = (how: Effect.Effect<void, EditRefused>) => {
      this.#open.delete(end);
      Deferred.doneUnsafe(end, how);
    };
    const settleAndEnd: Settle = (refusal) => {
      settle(refusal);
      finish(refusal === undefined ? Effect.void : new EditRefused({ reason: refusal }));
    };
    this.#open.add(end);
    this.#entries.push({ id, pending: { edits, settle: settleAndEnd } });
    return () => {
      const isDropped = this.remove(id) !== undefined;
      if (isDropped) finish(Effect.void);
      return isDropped;
    };
  }

  /** Gives `undefined` if the edits were dropped already. */
  remove(id: number) {
    const entry = this.#entries.find((one) => one.id === id);
    this.#entries = this.#entries.filter((one) => one !== entry);
    return entry?.pending;
  }

  refuse(id: number, reason: string) {
    this.remove(id)?.settle(reason);
  }

  refuseAll(reason: string) {
    for (const { id } of this.#entries) this.refuse(id, reason);
  }

  /** The places follow the text. An edit without a place cannot be done any more. */
  follow(changes: readonly Change[]) {
    for (const entry of this.#entries) {
      const { edits } = entry.pending;
      const kept = edits.flatMap((edit) => follow(edit, changes) ?? []);
      if (kept.length < edits.length) this.refuse(entry.id, "Source changed");
      else entry.pending = { ...entry.pending, edits: kept };
    }
  }
}
