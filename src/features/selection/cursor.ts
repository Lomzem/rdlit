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
  readonly #compiler: Positions;

  constructor(document: Pick<Editable, "subscribe">, compiler: Positions) {
    this.#compiler = compiler;
    document.subscribe(({ changes }) => {
      this.#place = follow(this.#place, changes);
      this.#kept = follow(this.#kept, changes);
    });
  }

  /** The selected register and field in the shown map. */
  get selected(): Declaration | undefined {
    const { sheet } = this.#compiler.compiled();
    const found = this.#place && this.#compiler.declarationAt(this.#place.node.from);
    if (!sheet || !this.#place || !found || !sheet.isRegister(found.node)) return undefined;
    const instances = sheet.instancesOf(found.node);
    const node = instances[this.#place.instance] ?? found.node;
    return { node, field: this.#fieldOf(sheet, node) };
  }

  #fieldOf(sheet: Sheet, node: number) {
    const start = this.#place?.field?.from;
    if (start === undefined) return -1;
    const fields = Array.from({ length: sheet.fieldCount(node) }, (_, index) => index);
    return fields.findIndex((index) => {
      const span = this.#compiler.spanInText(sheet.fieldSpan(node, index));
      return span !== undefined && span.from <= start && start < span.to;
    });
  }

  /** Selects in the map. */
  select({ node, field }: Declaration) {
    const { sheet } = this.#compiler.compiled();
    const place = sheet && this.#compiler.spanInText(sheet.span(node));
    if (!place) return;
    this.#place = {
      node: place,
      instance: sheet.instancesOf(node).indexOf(node),
      field: field < 0 ? undefined : this.#compiler.spanInText(sheet.fieldSpan(node, field)),
    };
  }

  /** Selects the register around a place in the text. Without one there, the selection stays. */
  selectAt(position: number) {
    const { sheet } = this.#compiler.compiled();
    const found = this.#compiler.declarationAt(position);
    if (!sheet || !found || !sheet.isRegister(found.node)) return;
    const current = this.selected;
    const isShared =
      current !== undefined &&
      sheet.typeSpan(current.node).from === sheet.typeSpan(found.node).from &&
      position !== this.#compiler.spanInText(sheet.span(found.node))?.from;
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
