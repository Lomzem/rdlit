import { countUpTo, type Sheet } from "#features/compile";
import { Sections } from "./groups.ts";
import type { Hits } from "./find.ts";
import { needsNumbers, wordsOf } from "./strip.ts";

export interface RowHeights {
  readonly folder: number;
  readonly register: number;
  /** What each further 32 bits add. */
  readonly word: number;
  /** What a strip adds that needs its own bit numbers. */
  readonly ruler: number;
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
  readonly sections?: Sections;
  readonly collapsed?: ReadonlySet<string>;
  readonly heights: RowHeights;
  readonly localRulers?: boolean;
  /** The open element of a container, or -1. */
  readonly openElement: (node: number) => number;
  /** Without them, all registers have a row. */
  readonly hits: Hits | undefined;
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
 * The rows of the map from top to bottom, with their places in pixels. A
 * register at the top level has its folder above it if the folder or the first address digits
 * change there.
 */
export class RowList {
  readonly nodes: number[] = [];
  readonly elements: (Elements | undefined)[] = [];
  readonly folders: boolean[] = [];
  readonly sections: Sections;
  readonly headerRows = new Map<number, number>();
  readonly tops: number[] = [0];
  readonly rowOfNode: Int32Array;
  /** By the width of a register, because a map has few of them. The key is negative with `msb0`. */
  readonly #heightOfWidth = new Map<number, number>();

  constructor(readonly input: RowsInput) {
    const { sheet, hits } = input;
    this.sections = input.sections ?? new Sections(sheet);
    this.rowOfNode = new Int32Array(sheet.size).fill(-1);
    if (!hits) this.#addNodes(0, sheet.size);
    else {
      for (const [at, node] of hits.nodes.entries()) {
        const before = this.nodes.at(-1);
        const heading =
          before === undefined ||
          sheet.folderId(before) !== sheet.folderId(node) ||
          sheet.page(before) !== sheet.page(node);
        this.#addRegister(node, heading, hits.hasField[at] === 1);
      }
    }
  }

  #addNodes(from: number, to: number) {
    const { sheet, openElement, heights } = this.input;
    let node = from;
    while (node < to) {
      if (sheet.isRegister(node)) {
        const group = this.sections.byNode[node];
        const heading = group?.first === node;
        if (heading) this.headerRows.set(node, this.nodes.length);
        if (heading && this.input.collapsed?.has(group.key)) {
          this.#add(node, undefined, true, 0);
          node = group.end;
          continue;
        }
        this.#addRegister(node, heading);
        node += 1;
        continue;
      }
      for (const elements of elementsOf(sheet.count(node), openElement(node))) {
        this.#add(node, elements, false, heights.branch);
        if (elements.open) this.#addNodes(node + 1, sheet.end(node));
      }
      node = sheet.end(node);
    }
  }

  #addRegister(node: number, folder: boolean, hasHit = false) {
    const { heights } = this.input;
    this.#add(node, undefined, folder, this.#heightOf(node) + (hasHit ? heights.hit : 0));
  }

  #heightOf(node: number) {
    const { sheet, heights } = this.input;
    const [width, msb0] = [sheet.width(node), sheet.isMsb0(node)];
    const key = msb0 ? -width : width;
    const known = this.#heightOfWidth.get(key);
    if (known !== undefined) return known;
    const words = wordsOf(width, msb0);
    const rulers = words.filter((word) =>
      needsNumbers(word, sheet, this.input.localRulers ? width : undefined),
    ).length;
    const height = heights.register + (words.length - 1) * heights.word + rulers * heights.ruler;
    this.#heightOfWidth.set(key, height);
    return height;
  }

  #add(node: number, elements: Elements | undefined, folder: boolean, height: number) {
    const top = this.tops.at(-1) ?? 0;
    if (height > 0 && (!elements || elements.open)) this.rowOfNode[node] = this.nodes.length;
    this.nodes.push(node);
    this.elements.push(elements);
    this.folders.push(folder);
    this.tops.push(top + (folder ? this.input.heights.folder : 0) + height);
  }
}

/** The map reserves space only for a new register at its insertion point. */
export class Rows {
  readonly #list: RowList;
  readonly #insertAt: number;
  readonly #insertHeight: number;
  readonly insertTop: number;

  constructor(list: RowList, insert?: { readonly after: number; readonly height: number }) {
    this.#list = list;
    const after = insert ? this.of(insert.after) : -1;
    this.#insertAt = after < 0 || this.elements(after) ? this.length : after + 1;
    this.#insertHeight = insert?.height ?? 0;
    this.insertTop = this.#baseTop(this.#insertAt);
  }

  get length() {
    return this.#list.nodes.length;
  }

  get height() {
    return this.top(this.length);
  }

  node(row: number) {
    return this.#list.nodes[row] ?? 0;
  }

  /** The elements of a container, or `undefined` for a register. */
  elements(row: number) {
    return this.#list.elements[row];
  }

  isCollapsed(row: number) {
    return this.hasFolder(row) && this.of(this.node(row)) < 0;
  }

  headerOf(node: number) {
    return this.#list.headerRows.get(node) ?? -1;
  }

  group(row: number) {
    return this.#list.sections.byNode[this.node(row)];
  }

  hasFolder(row: number) {
    return this.#list.folders[row] ?? false;
  }

  #baseTop(row: number) {
    const { tops } = this.#list;
    return tops[row] ?? tops.at(-1) ?? 0;
  }

  /** The top of the row with its folder. */
  top(row: number) {
    return this.#baseTop(row) + (row >= this.#insertAt ? this.#insertHeight : 0);
  }

  /** The top of the row below its folder. */
  bodyTop(row: number) {
    return (
      this.top(row) +
      (this.hasFolder(row) && !this.isCollapsed(row) ? this.#list.input.heights.folder : 0)
    );
  }

  bottom(row: number) {
    return row + 1 === this.#insertAt ? this.insertTop : this.top(row + 1);
  }

  /** The height of a row without its folder. */
  bodyHeight(row: number) {
    return this.bottom(row) - this.bodyTop(row);
  }

  at(offset: number) {
    if (offset >= this.insertTop && offset < this.insertTop + this.#insertHeight) {
      return Math.max(0, this.#insertAt - 1);
    }
    const base = offset < this.insertTop ? offset : offset - this.#insertHeight;
    return Math.max(0, Math.min(this.length, countUpTo(this.#list.tops, base)) - 1);
  }

  /** Walk the visible address order, skipping containers and collapsed folders. */
  adjacent(row: number, direction: 1 | -1) {
    if (row < 0) return undefined;
    for (let next = row + direction; next >= 0 && next < this.length; next += direction) {
      if (!this.elements(next) && !this.isCollapsed(next)) return this.node(next);
    }
    return undefined;
  }

  /** The row of a node, or -1. */
  of(node: number) {
    return this.#list.rowOfNode[node] ?? -1;
  }
}
