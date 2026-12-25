/** Holds each text once. A column has only the places of its texts. */
export class Strings {
  readonly #places = new Map<string, number>([["", 0]]);
  readonly #parts: string[] = [""];

  place(text: string) {
    const placed = this.#places.get(text);
    if (placed !== undefined) return placed;
    const place = this.#parts.length;
    this.#places.set(text, place);
    this.#parts.push(text);
    return place;
  }

  at(place: number) {
    return this.#parts[place] ?? "";
  }

  get size() {
    return this.#parts.length;
  }

  finish() {
    let end = 0;
    const ends = Uint32Array.from(this.#parts, ({ length }) => (end += length));
    return { strings: this.#parts.join(""), stringEnds: ends };
  }
}

/** A part of a text. If there is no room, only a name can be cut. */
export interface Part {
  readonly text: string;
  readonly isName: boolean;
}

/** `Q0, Q1, 5 more`. */
export function namesIn(names: readonly string[]): readonly Part[] {
  const more = names.length - 2;
  const shown = names
    .slice(0, 2)
    .flatMap((text, index) => [
      ...(index > 0 ? [{ text: ", ", isName: false }] : []),
      { text, isName: true },
    ]);
  return more > 0 ? [...shown, { text: `, ${more} more`, isName: false }] : shown;
}

export function textOf(parts: readonly Part[]) {
  return parts.map(({ text }) => text).join("");
}

export function namesText(names: readonly string[]) {
  return textOf(namesIn(names));
}

export function textAt(
  { strings, stringEnds }: { readonly strings: string; readonly stringEnds: Uint32Array },
  place = 0,
) {
  return strings.slice(place === 0 ? 0 : stringEnds[place - 1], stringEnds[place]);
}
