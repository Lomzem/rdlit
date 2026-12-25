import { countUpTo, type Sheet } from "#features/compile";
import type { Hits } from "./find.ts";

export interface RowHeights {
  readonly folder: number;
  readonly register: number;
  /** What each further 32 bits add. */
  readonly word: number;
  readonly hit: number;
  readonly branch: number;
}

/** One element of an array of containers, or a run of closed ones. */
export interface Elements {
  readonly first: number;
  readonly last: number;
  readonly open: boolean;
}

export interface RowsInput {
  readonly sheet: Sheet;
  readonly heights: RowHeights;
  /** The open element of a container, or -1. */
  readonly openElement: (node: number) => number;
  /** Without them, all registers have a row. */
  readonly hits: Hits | undefined;
  readonly open: { readonly node: number; readonly height: number } | undefined;
}

const LISTED_ELEMENTS = 4;

/** The elements of an array that get a row. A long array folds what lies around its open element. */
export function elementsOf(count: number, open: number): readonly Elements[] {
  if (count <= LISTED_ELEMENTS) {
    return Array.from({ length: count }, (_, index) => ({
      first: index,
      last: index,
      open: index === open,
    }));
  }
  if (open < 0) return [{ first: 0, last: count - 1, open: false }];
  return [
    { first: 0, last: open - 1, open: false },
    { first: open, last: open, open: true },
    { first: open + 1, last: count - 1, open: false },
  ].filter(({ first, last }) => first <= last);
}

/**
 * The rows of the map from top to bottom, with their places in pixels. A register at the top level
 * has its folder above it if the folder or the first address digits change there.
 */
export class Rows {
  readonly #nodes: number[] = [];
  readonly #elements: (Elements | undefined)[] = [];
  readonly #folders: boolean[] = [];
  readonly #tops: number[] = [0];
  readonly #rowOfNode: Int32Array;

  constructor(private readonly input: RowsInput) {
    const { sheet, hits } = input;
    this.#rowOfNode = new Int32Array(sheet.size).fill(-1);
    if (!hits) this.#addNodes(0, sheet.size, true);
    else {
      for (const [at, node] of hits.nodes.entries()) {
        this.#addRegister(node, true, hits.hasField[at] === 1);
      }
    }
  }

  #addNodes(from: number, to: number, isTop: boolean) {
    const { sheet, openElement, heights } = this.input;
    let node = from;
    while (node < to) {
      if (sheet.isRegister(node)) this.#addRegister(node, isTop);
      if (sheet.isRegister(node) || sheet.isFlat(node)) {
        node += 1;
        continue;
      }
      for (const elements of elementsOf(sheet.count(node), openElement(node))) {
        this.#add(node, elements, false, heights.branch);
        if (elements.open) this.#addNodes(node + 1, sheet.end(node), false);
      }
      node = sheet.end(node);
    }
  }

  #addRegister(node: number, isTop: boolean, hasHit = false) {
    const { sheet, heights, open } = this.input;
    const before = this.#elements.at(-1) ? undefined : this.#nodes.at(-1);
    const folder =
      isTop &&
      (before === undefined ||
        sheet.folderId(before) !== sheet.folderId(node) ||
        sheet.page(before) !== sheet.page(node));
    const words = Math.max(1, Math.ceil(sheet.width(node) / 32));
    const height =
      heights.register +
      (words - 1) * heights.word +
      (hasHit ? heights.hit : 0) +
      (open?.node === node ? open.height : 0);
    this.#add(node, undefined, folder, height);
  }

  #add(node: number, elements: Elements | undefined, folder: boolean, height: number) {
    const top = this.#tops.at(-1) ?? 0;
    if (!elements || elements.open) this.#rowOfNode[node] = this.#nodes.length;
    this.#nodes.push(node);
    this.#elements.push(elements);
    this.#folders.push(folder);
    this.#tops.push(top + (folder ? this.input.heights.folder : 0) + height);
  }

  get length() {
    return this.#nodes.length;
  }

  get height() {
    return this.#tops.at(-1) ?? 0;
  }

  node(row: number) {
    return this.#nodes[row] ?? 0;
  }

  /** The elements of a container, or `undefined` for a register. */
  elements(row: number) {
    return this.#elements[row];
  }

  hasFolder(row: number) {
    return this.#folders[row] ?? false;
  }

  /** The top of the row with its folder. */
  top(row: number) {
    return this.#tops[row] ?? this.height;
  }

  /** The top of the row below its folder. */
  bodyTop(row: number) {
    return this.top(row) + (this.hasFolder(row) ? this.input.heights.folder : 0);
  }

  bottom(row: number) {
    return this.top(row + 1);
  }

  at(offset: number) {
    return Math.max(0, Math.min(this.length, countUpTo(this.#tops, offset)) - 1);
  }

  /** The row of a node, or -1. */
  of(node: number) {
    return this.#rowOfNode[node] ?? -1;
  }
}
