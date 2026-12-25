import type { Instance, ToolPlace } from "@lomzem/rdl";
import type { Columns } from "./columns.ts";
import type { Node } from "./instances.ts";
import { countUpTo } from "./sheet.ts";
import type { Table } from "./table.ts";

/** How many of the sorted places lie in each piece of the text. */
export function countIn(places: readonly number[], from: Int32Array, to: Int32Array) {
  const counts = new Uint32Array(from.length);
  if (places.length === 0) return counts;
  return counts.map((_, at) => {
    const [start = -1, end = -1] = [from[at], to[at]];
    return start < 0 ? 0 : countUpTo(places, end - 1) - countUpTo(places, start - 1);
  });
}

/** What `systemrdl-compiler` adds, for each node that it puts elsewhere, also in some elements. */
export function shiftsOf(
  places: readonly ToolPlace[],
  nodes: readonly Node[],
): Pick<Columns, "addressShift" | "strideShift" | "shiftedNode"> {
  const addressShift = new BigInt64Array(nodes.length);
  const strideShift = new BigInt64Array(nodes.length);
  if (places.length === 0) return { addressShift, strideShift, shiftedNode: new Uint32Array() };
  const indexes = new Map<Instance, number>(nodes.map((node, index) => [node, index]));
  const shifted: number[] = [];
  for (const place of places) {
    const index = indexes.get(place.instance);
    if (index === undefined || !("address" in place)) continue;
    const { address, stride = 0n } = place.instance;
    addressShift[index] = place.address - address;
    strideShift[index] = (place.stride ?? stride) - stride;
    shifted.push(index);
  }
  return { addressShift, strideShift, shiftedNode: Uint32Array.from(shifted).toSorted() };
}

/** The registers in the order of their addresses. */
export function searchOf(
  addresses: BigUint64Array,
  texts: readonly string[],
  rows: Table<"nameEnd" | "folderEnd" | "digitsEnd">,
): Pick<Columns, "search" | "searchNode" | "searchParts"> {
  const registers = texts.flatMap((text, node) => (text === "" ? [] : [node]));
  const searchNode = Uint32Array.from(registers).toSorted((one, other) => {
    const [a = 0n, b = 0n] = [addresses[one], addresses[other]];
    if (a === b) return one - other;
    return a < b ? -1 : 1;
  });
  const inner = [rows.get("nameEnd"), rows.get("folderEnd"), rows.get("digitsEnd")];
  const searchParts = new Uint32Array(searchNode.length * 4 + 1);
  let start = 0;
  for (const [entry, node] of searchNode.entries()) {
    for (const [part, ends] of inner.entries()) {
      searchParts[entry * 4 + part + 1] = start + (ends[node] ?? 0);
    }
    start += texts[node]?.length ?? 0;
    searchParts[entry * 4 + 4] = start;
  }
  return {
    search: Array.from(searchNode, (node) => texts[node]).join(""),
    searchNode,
    searchParts,
  };
}

type SpanNames = "from" | "to" | "typeFrom" | "typeTo";

interface Found {
  readonly from: number;
  readonly to: number;
  readonly node: number;
  readonly field: number;
}

class Spans {
  readonly #from: Float64Array;
  readonly #to: Int32Array;
  readonly #node: Int32Array;
  readonly #field: Int32Array;
  #length = 0;

  constructor(most: number) {
    this.#from = new Float64Array(most);
    this.#to = new Int32Array(most);
    this.#node = new Int32Array(most);
    this.#field = new Int32Array(most);
  }

  add(rows: Table<SpanNames>, row: number, node: number, field: number) {
    const [from = 0, to = 0] = [rows.get("from")[row], rows.get("to")[row]];
    const [typeFrom = 0, typeTo = 0] = [rows.get("typeFrom")[row], rows.get("typeTo")[row]];
    this.#push(from, to, node, field);
    if (typeFrom !== from || typeTo !== to) this.#push(typeFrom, typeTo, node, field);
  }

  #push(from: number, to: number, node: number, field: number) {
    const at = this.#length;
    // One number holds the start and the turn, because a sort of numbers needs no function.
    this.#from[at] = from * this.#from.length + at;
    this.#to[at] = to;
    this.#node[at] = node;
    this.#field[at] = field;
    this.#length += 1;
  }

  #at(key: number): Found {
    const at = key % this.#from.length;
    const from = (key - at) / this.#from.length;
    const [to = 0, node = 0, field = -1] = [this.#to[at], this.#node[at], this.#field[at]];
    return { from, to, node, field };
  }

  /** By their starts, and a span before those in it. The first of several equal ones stands. */
  *sorted() {
    let same: Found[] = [];
    for (const key of this.#from.subarray(0, this.#length).toSorted()) {
      const next = this.#at(key);
      if (same.length > 0 && same[0]?.from !== next.from) {
        yield* onceEach(same);
        same = [];
      }
      same.push(next);
    }
    yield* onceEach(same);
  }
}

function onceEach(same: readonly Found[]) {
  if (same.length < 2) return same;
  const own = new Map<number, Found>();
  for (const one of same) if (!own.has(one.to)) own.set(one.to, one);
  return [...own.values()].toSorted((one, other) => other.to - one.to);
}

/** Several instances can share a declaration. The first one stands for it. */
export function spansOf(
  nodes: Table<SpanNames | "fieldStart">,
  fields: Table<SpanNames>,
): Pick<Columns, "spanFrom" | "spanTo" | "spanParent" | "spanNode" | "spanField"> {
  const spans = new Spans(Math.max(1, 2 * (nodes.length + fields.length)));
  const starts = nodes.get("fieldStart");
  for (let node = 0; node < nodes.length; node += 1) {
    spans.add(nodes, node, node, -1);
    const end = starts[node + 1] ?? fields.length;
    for (let field = starts[node] ?? 0; field < end; field += 1) {
      spans.add(fields, field, node, field);
    }
  }
  const all = [...spans.sorted()];
  const around: number[] = [];
  const parents = all.map(({ from, to }, index) => {
    while (around.length > 0) {
      const last = all[around.at(-1) ?? 0];
      if (last && last.from <= from && to <= last.to) break;
      around.pop();
    }
    const parent = around.at(-1) ?? -1;
    around.push(index);
    return parent;
  });
  return {
    spanFrom: Uint32Array.from(all, ({ from }) => from),
    spanTo: Uint32Array.from(all, ({ to }) => to),
    spanParent: Int32Array.from(parents),
    spanNode: Uint32Array.from(all, ({ node }) => node),
    spanField: Int32Array.from(all, ({ field }) => field),
  };
}
