import type { Change } from "#features/document";
import type { MapEdit } from "./edits.ts";
import { moveSpan } from "./spans.ts";

/** Tells whether the text has the edits now. A refusal has a short reason, and changes nothing. */
export type Settle = (refusal: string | undefined) => void;

export interface Pending {
  readonly edits: readonly MapEdit[];
  readonly label: string;
  readonly settle: Settle;
}

function follow(edit: MapEdit, changes: readonly Change[]): MapEdit | undefined {
  if (!edit.at) return edit;
  const own = moveSpan(edit.at.own, changes);
  const type = moveSpan(edit.at.type, changes);
  return own && type && { ...edit, at: { ...edit.at, own, type } };
}

/** The edits of the map that the text does not have yet, in the order of the user. */
export class EditQueue {
  #entries: { readonly id: number; pending: Pending }[] = [];
  #nextId = 0;

  get isEmpty() {
    return this.#entries.length === 0;
  }

  /** The edits to prepare now, with their places in the current text. */
  get first() {
    return this.#entries[0];
  }

  add(pending: Pending) {
    const id = this.#nextId++;
    this.#entries.push({ id, pending });
    return id;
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
      const moved = edits.flatMap((edit) => follow(edit, changes) ?? []);
      if (moved.length < edits.length) this.refuse(entry.id, "Source changed");
      else entry.pending = { ...entry.pending, edits: moved };
    }
  }
}
