import { moved, type Compiler, type Declaration, type Sheet, type Span } from "#features/compile";
import type { Change, Editable } from "#features/documents";

type Positions = Pick<Compiler, "compiled" | "spanInText" | "declarationAt">;

interface Place {
  /** Where the text makes the register. */
  readonly node: Span;
  /** Which of the instances that share this text, for example in two uses of one register file. */
  readonly instance: number;
  /** Where the text makes the field, or `undefined`. */
  readonly field: Span | undefined;
}

function follow(place: Place | undefined, changes: readonly Change[]): Place | undefined {
  const node = place && moved(place.node, changes);
  if (!node) return undefined;
  return { ...place, node, field: place.field && moved(place.field, changes) };
}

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

  /**
   * Make it before the compiler, which tells its listener at once about an edit. The selection must
   * have followed the edit by then.
   */
  constructor(document: Pick<Editable, "subscribe">, compiler: () => Positions) {
    this.#compiler = compiler;
    document.subscribe(({ changes }) => {
      this.#place = follow(this.#place, changes);
      this.#kept = follow(this.#kept, changes);
      this.#chosen = this.#chosen.flatMap((place) => follow(place, changes) ?? []);
    });
  }

  /** The selected register and field in the shown map. */
  get selected(): Declaration | undefined {
    const { sheet } = this.#compiler().compiled();
    if (!sheet) return undefined;
    const node = this.#nodeAt(sheet, this.#place);
    return node === undefined ? undefined : { node, field: this.#fieldOf(sheet, node) };
  }

  #nodeAt(sheet: Sheet, place: Place | undefined) {
    const found = place && this.#compiler().declarationAt(place.node.from);
    if (!found || !sheet.isRegister(found.node)) return undefined;
    return sheet.instancesOf(found.node)[place.instance] ?? found.node;
  }

  /** The chosen registers in the shown map, from the first one in the text to the last one. */
  get chosen(): readonly number[] {
    const { sheet } = this.#compiler().compiled();
    if (!sheet) return [];
    const nodes = this.#chosen.flatMap((place) => this.#nodeAt(sheet, place) ?? []);
    return [...new Set(nodes)].toSorted((one, other) => one - other);
  }

  choose(nodes: readonly number[]) {
    const { sheet } = this.#compiler().compiled();
    this.#chosen = sheet
      ? nodes.flatMap((node) => this.#placeOf(sheet, { node, field: -1 }) ?? [])
      : [];
  }

  #fieldOf(sheet: Sheet, node: number) {
    const start = this.#place?.field?.from;
    if (start === undefined) return -1;
    const fields = Array.from({ length: sheet.fieldCount(node) }, (_, index) => index);
    return fields.findIndex((index) => {
      const span = this.#compiler().spanInText(sheet.fieldSpan(node, index));
      return span !== undefined && span.from <= start && start < span.to;
    });
  }

  #placeOf(sheet: Sheet, { node, field }: Declaration): Place | undefined {
    const place = this.#compiler().spanInText(sheet.span(node));
    return (
      place && {
        node: place,
        instance: sheet.instancesOf(node).indexOf(node),
        field: field < 0 ? undefined : this.#compiler().spanInText(sheet.fieldSpan(node, field)),
      }
    );
  }

  /** Selects in the map. */
  select(declaration: Declaration) {
    const { sheet } = this.#compiler().compiled();
    this.#place = (sheet && this.#placeOf(sheet, declaration)) ?? this.#place;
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
