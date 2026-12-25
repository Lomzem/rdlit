import type { Compiler, Declaration, Sheet } from "#features/compile";
import type { Change, Document } from "#features/document";

type Positions = Pick<Compiler, "compiled" | "toText" | "toSheet">;

interface Place {
  /** Where the text makes the register. */
  readonly node: number;
  /** Which of the instances that share this text, for example in two uses of one register file. */
  readonly instance: number;
  /** Where the text makes the field, or `undefined`. */
  readonly field: number | undefined;
}

function moved(position: number, changes: readonly Change[]) {
  let place = position;
  for (const { from, to, insert } of changes) {
    if (from < place && place < to) return undefined;
    if (from < place || (from === place && from === to)) place += insert.length - (to - from);
  }
  return place;
}

function follow(place: Place | undefined, changes: readonly Change[]): Place | undefined {
  const node = place && moved(place.node, changes);
  if (!place || node === undefined) return undefined;
  const field = place.field === undefined ? undefined : moved(place.field, changes);
  return { ...place, node, field };
}

/**
 * The one selection that the map and the source share. It is a place in the current text, so edits
 * move it and a new map finds the same register again, also under a new name or address.
 */
export class Cursor {
  #place: Place | undefined;
  #kept: Place | undefined;
  readonly #compiler: Positions;

  constructor(document: Pick<Document, "subscribe">, compiler: Positions) {
    this.#compiler = compiler;
    document.subscribe(({ changes }) => {
      this.#place = follow(this.#place, changes);
      this.#kept = follow(this.#kept, changes);
    });
  }

  /** The selected register and field in the shown map. */
  get selected(): Declaration | undefined {
    const { sheet } = this.#compiler.compiled();
    if (!sheet || !this.#place) return undefined;
    const start = this.#compiler.toSheet(this.#place.node);
    const found = sheet.declarationAt(start);
    if (!found || !sheet.isRegister(found.node)) return undefined;
    const instances = sheet.instancesOf(found.node);
    const node = instances[this.#place.instance] ?? found.node;
    return { node, field: this.#fieldOf(sheet, node) };
  }

  #fieldOf(sheet: Sheet, node: number) {
    if (this.#place?.field === undefined) return -1;
    const start = this.#compiler.toSheet(this.#place.field);
    const fields = Array.from({ length: sheet.fieldCount(node) }, (_, index) => index);
    return fields.findIndex((index) => sheet.fieldSpan(node, index).from === start);
  }

  /** Selects in the map. */
  select({ node, field }: Declaration) {
    const { sheet } = this.#compiler.compiled();
    const start = sheet && this.#compiler.toText(sheet.span(node).from);
    if (!sheet || start === undefined) return;
    this.#place = {
      node: start,
      instance: sheet.instancesOf(node).indexOf(node),
      field: field < 0 ? undefined : this.#compiler.toText(sheet.fieldSpan(node, field).from),
    };
  }

  /** Selects the register around a place in the text. Without one there, the selection stays. */
  selectAt(position: number) {
    const { sheet } = this.#compiler.compiled();
    const found = sheet?.declarationAt(this.#compiler.toSheet(position));
    if (!sheet || !found || !sheet.isRegister(found.node)) return;
    const current = this.selected;
    const isShared =
      current !== undefined &&
      sheet.typeSpan(current.node).from === sheet.typeSpan(found.node).from &&
      position !== this.#compiler.toText(sheet.span(found.node).from);
    this.select(isShared ? { node: current.node, field: found.field } : found);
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
    return this.#place && (this.#place.field ?? this.#place.node);
  }
}
