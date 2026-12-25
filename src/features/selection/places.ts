import { moved, type Compiler, type Declaration, type Sheet, type Span } from "#features/compile";
import type { Change } from "#features/documents";

export type Positions = Pick<Compiler, "compiled" | "spanInText" | "declarationAt">;

/** A register or a field in the current text. Unlike its number, it is the same in the next map. */
export interface Place {
  /** Where the text makes the register. */
  readonly node: Span;
  /** Which of the instances that share this text, for example in two uses of one register file. */
  readonly instance: number;
  /** Where the text makes the field, or `undefined`. */
  readonly field: Span | undefined;
}

/** Without its field, the place is the one of the register. */
export function movedPlace(
  place: Place | undefined,
  changes: readonly Change[],
): Place | undefined {
  const node = place && moved(place.node, changes);
  if (!node) return undefined;
  return { ...place, node, field: place.field && moved(place.field, changes) };
}

/** The way between the numbers of the shown map and the places in the current text. */
export class Places {
  readonly #compiler: () => Positions;

  constructor(compiler: () => Positions) {
    this.#compiler = compiler;
  }

  of({ node, field }: Declaration): Place | undefined {
    const { compiled, spanInText } = this.#compiler();
    const { sheet } = compiled();
    const span = sheet && spanInText(sheet.span(node));
    return (
      span && {
        node: span,
        instance: sheet.instancesOf(node).indexOf(node),
        field: field < 0 ? undefined : spanInText(sheet.fieldSpan(node, field)),
      }
    );
  }

  find(place: Place | undefined): Declaration | undefined {
    const { compiled, declarationAt } = this.#compiler();
    const { sheet } = compiled();
    const found = place && declarationAt(place.node.from);
    if (!sheet || !found || !sheet.isRegister(found.node)) return undefined;
    const node = sheet.instancesOf(found.node)[place.instance] ?? found.node;
    return { node, field: this.#fieldAt(sheet, node, place.field?.from) };
  }

  #fieldAt(sheet: Sheet, node: number, start: number | undefined) {
    if (start === undefined) return -1;
    const fields = Array.from({ length: sheet.fieldCount(node) }, (_, index) => index);
    return fields.findIndex((index) => {
      const span = this.#compiler().spanInText(sheet.fieldSpan(node, index));
      return span !== undefined && span.from <= start && start < span.to;
    });
  }
}
