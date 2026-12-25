import type { Declaration } from "#features/compile";
import type { Editable } from "#features/documents";
import { movedPlace, Places, type Place, type Positions } from "./places.ts";

/**
 * The one selection that the map and the source share. It is a place in the current text, so edits
 * move it and a new map finds the same register again, also under a new name or address.
 */
export class Cursor {
  #place: Place | undefined;
  #kept: Place | undefined;
  /** The registers that the user chose for one command. */
  #chosen: readonly Place[] = [];
  readonly #compiler: () => Positions;
  readonly #places: Places;

  /**
   * Make it before the compiler, which tells its listener at once about an edit. The selection must
   * have followed the edit by then.
   */
  constructor(document: Pick<Editable, "subscribe">, compiler: () => Positions) {
    this.#compiler = compiler;
    this.#places = new Places(compiler);
    document.subscribe(({ changes }) => {
      this.#place = movedPlace(this.#place, changes);
      this.#kept = movedPlace(this.#kept, changes);
      this.#chosen = this.#chosen.flatMap((place) => movedPlace(place, changes) ?? []);
    });
  }

  /** The selected register and field in the shown map. */
  get selected(): Declaration | undefined {
    return this.#places.find(this.#place);
  }

  /** The chosen registers in the shown map, from the first one in the text to the last one. */
  get chosen(): readonly number[] {
    const nodes = this.#chosen.flatMap((place) => this.#places.find(place)?.node ?? []);
    return [...new Set(nodes)].toSorted((one, other) => one - other);
  }

  choose(nodes: readonly number[]) {
    this.#chosen = nodes.flatMap((node) => this.#places.of({ node, field: -1 }) ?? []);
  }

  /** Selects in the map. */
  select(declaration: Declaration) {
    this.#place = this.#places.of(declaration) ?? this.#place;
  }

  /** Selects the register around a place in the text. Without one there, the selection stays. */
  selectAt(position: number) {
    const { sheet } = this.#compiler().compiled();
    const found = this.#compiler().declarationAt(position);
    if (!sheet || !found || !sheet.isRegister(found.node)) return;
    const current = this.selected;
    const isShared =
      current !== undefined &&
      sheet.typeSpan(current.node).from === sheet.typeSpan(found.node).from &&
      position !== this.#compiler().spanInText(sheet.span(found.node))?.from;
    this.select(isShared ? { node: current.node, field: found.field } : found);
  }

  /** An edit can cut the start of the selected text. A new map tells where all of it is. */
  renew() {
    const { selected } = this;
    if (selected) this.select(selected);
  }

  /** Remembers the selection. Edits move it too. */
  keep() {
    this.#kept = this.#place;
  }

  restore() {
    this.#place = this.#kept;
  }

  /** Where the text declares the selected field, or else the register. */
  get position() {
    return this.#place && (this.#place.field ?? this.#place.node).from;
  }
}
