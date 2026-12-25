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

const COMMENTS = /\/\*.*?\*\/|\/\/[^\n]*/gsu;

export function withoutComments(text: string) {
  return text.replaceAll(COMMENTS, "");
}

/** A part of a text. If there is no room, only a name can be cut. */
export interface Part {
  readonly text: string;
  readonly isName: boolean;
}

/** `Q0, Q1, 5 more`. The first two of `count` names are enough. */
export function namesIn(names: readonly string[], count = names.length): readonly Part[] {
  const more = count - 2;
  const shown = names
    .slice(0, 2)
    .flatMap((text, index) => [
      ...(index > 0 ? [{ text: ", ", isName: false }] : []),
      { text, isName: true },
    ]);
  return more > 0 ? [...shown, { text: `, ${more} more`, isName: false }] : shown;
}

/** `+ Q0, Q1, 5 more`, for what else an edit changes. */
export function othersIn(names: readonly string[], count = names.length): readonly Part[] {
  return count === 0 ? [] : [{ text: "+ ", isName: false }, ...namesIn(names, count)];
}

export function textOf(parts: readonly Part[]) {
  return parts.map(({ text }) => text).join("");
}

export function namesText(names: readonly string[]) {
  return textOf(namesIn(names));
}

/** The names keep their ends, because similar names differ there more often. */
function shortened(name: string, length: number) {
  const start = Math.ceil(length / 2) - 1;
  return name.length <= length ? name : `${name.slice(0, start)}…${name.slice(start + 1 - length)}`;
}

/** One line of a text. The longest names get shorter first, and what is no name stays whole. */
export function oneLine(parts: readonly Part[], room: number, measure: (text: string) => number) {
  let line = textOf(parts);
  let length = Math.max(0, ...parts.map(({ text, isName }) => (isName ? text.length : 0)));
  while (length > 3 && measure(line) > room) {
    length -= 1;
    const most = length;
    line = parts.map(({ text, isName }) => (isName ? shortened(text, most) : text)).join("");
  }
  return line;
}

export function textAt(
  { strings, stringEnds }: { readonly strings: string; readonly stringEnds: Uint32Array },
  place = 0,
) {
  return strings.slice(place === 0 ? 0 : stringEnds[place - 1], stringEnds[place]);
}
