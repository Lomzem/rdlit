import type { Compiler, Declaration, Sheet, Span } from "#features/compile";
import type { Change, Document } from "#features/document";

type Positions = Pick<Compiler, "compiled" | "toText" | "toSheet">;

interface Place {
  /** Where the text makes the register. */
  readonly node: Span;
  /** Which of the instances that share this text, for example in two uses of one register file. */
  readonly instance: number;
  /** Where the text makes the field, or `undefined`. */
  readonly field: Span | undefined;
}

/** Text that takes the place of the start keeps the declaration, unless nothing of it is left. */
function moved({ from, to }: Span, changes: readonly Change[]): Span | undefined {
  let place = { from, to };
  for (const change of changes) {
    const { from: start, to: end, insert } = change;
    const isCut = start < place.from && place.from < end;
    if (isCut || (start === place.from && place.to <= end && start < end)) return undefined;
    const shift = insert.length - (end - start);
    const isBefore = start < place.from || (start === place.from && start === end);
    place = {
      from: isBefore ? place.from + shift : place.from,
      to: start < place.to ? Math.max(place.to, end) + shift : place.to,
    };
  }
  return place;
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
    const start = this.#compiler.toSheet(this.#place.node.from);
    const found = sheet.declarationAt(start);
    if (!found || !sheet.isRegister(found.node)) return undefined;
    const instances = sheet.instancesOf(found.node);
    const node = instances[this.#place.instance] ?? found.node;
    return { node, field: this.#fieldOf(sheet, node) };
  }

  #fieldOf(sheet: Sheet, node: number) {
    if (this.#place?.field === undefined) return -1;
    const start = this.#compiler.toSheet(this.#place.field.from);
    const fields = Array.from({ length: sheet.fieldCount(node) }, (_, index) => index);
    return fields.findIndex((index) => sheet.fieldSpan(node, index).from === start);
  }

  /** Where a part of the compiled text is now, or `undefined` if an edit removed its start. */
  #inText({ from, to }: Span): Span | undefined {
    const start = this.#compiler.toText(from);
    if (start === undefined) return undefined;
    return { from: start, to: Math.max(start, this.#compiler.toText(to, -1) ?? start) };
  }

  /** Selects in the map. */
  select({ node, field }: Declaration) {
    const { sheet } = this.#compiler.compiled();
    const place = sheet && this.#inText(sheet.span(node));
    if (!place) return;
    this.#place = {
      node: place,
      instance: sheet.instancesOf(node).indexOf(node),
      field: field < 0 ? undefined : this.#inText(sheet.fieldSpan(node, field)),
    };
  }

  /** Selects the register around a place in the text. Without one there, the selection stays. */
  selectAt(position: number) {
    const { sheet } = this.#compiler.compiled();
    const found = sheet?.declarationAt(this.#compiler.toSheet(position));
    if (!sheet || !found || !sheet.isRegister(found.node)) return;
    // New text at the edge of a register has the same place in the compiled text as that edge.
    const isAround = [sheet.span(found.node), sheet.typeSpan(found.node)].some((span) => {
      const { from, to } = this.#inText(span) ?? { from: position, to: position };
      return from <= position && position <= to;
    });
    if (!isAround) return;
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
    return this.#place && (this.#place.field ?? this.#place.node).from;
  }
}
