import type { FieldInstance, Instance, RegisterMap } from "@lomzem/rdl";
import type { Columns } from "./columns.ts";
import { addressText, hexText } from "./drafts.ts";
import type { Node } from "./instances.ts";
import type { Packed } from "./pack.ts";
import { Sheet } from "./sheet.ts";

function isStrange({ shiftedNode, notes, strideShift }: Columns) {
  return shiftedNode.length > 0 || notes.length > 0 || strideShift.some((shift) => shift !== 0n);
}

/**
 * One of the two maps, with ways from an instance to its place in the columns. The page takes the
 * columns away, so this keeps what a comparison needs of them.
 */
export class Side {
  readonly map: RegisterMap;
  readonly nodes: readonly Node[];
  readonly #text: string;
  /** The whole map, if `systemrdl-compiler` has parts of it in another way. */
  readonly #strange: Sheet | undefined;
  readonly #fields: readonly FieldInstance[];
  readonly #parent: Int32Array;
  readonly #end: Int32Array;
  readonly #flat: Int32Array;
  readonly #fieldStart: Int32Array;
  #places: ReadonlyMap<Instance, number> | undefined;

  constructor({ map, nodes, fields, columns, packing }: Packed) {
    this.map = map;
    this.#text = packing.text;
    this.nodes = nodes;
    this.#fields = fields;
    this.#parent = packing.nodes.get("parent");
    this.#end = packing.nodes.get("end");
    this.#flat = packing.nodes.get("flat");
    this.#fieldStart = packing.nodes.get("fieldStart");
    this.#strange = isStrange(columns) ? new Sheet(structuredClone(columns)) : undefined;
  }

  node(instance: Instance | undefined) {
    this.#places ??= new Map(this.nodes.map((node, index) => [node, index]));
    return instance ? (this.#places.get(instance) ?? -1) : -1;
  }

  field(instance: FieldInstance | undefined, node: number) {
    if (!instance || node < 0) return -1;
    const fields = this.#fields.slice(this.#fieldStart[node], this.#fieldStart[node + 1]);
    return fields.indexOf(instance);
  }

  get isStrange() {
    return this.#strange !== undefined;
  }

  /** How far `systemrdl-compiler` moves a node beside what a row around it tells. */
  #shift(node: number) {
    let around = this.#parent[node] ?? -1;
    while (around >= 0 && this.isSplit(around)) around = this.#parent[around] ?? -1;
    const sheet = this.#strange;
    return sheet ? sheet.addressShift(node) - (around < 0 ? 0n : sheet.addressShift(around)) : 0n;
  }

  /** What `systemrdl-compiler` makes of a node. */
  facts(node: number) {
    const { address = 0n, stride, size = 0n } = this.nodes[node] ?? {};
    const strideShift = this.#strange?.strideShift(node) ?? 0n;
    return {
      shift: this.#shift(node),
      address: addressText(address + (this.#strange?.addressShift(node) ?? 0n)),
      strideShift,
      stride: `+= ${hexText((stride ?? size) + strideShift)}`,
      notes: this.#strange?.notes(node).join(", ") ?? "",
    };
  }

  /** The node with this path. */
  at(path: string | undefined) {
    return path === undefined ? undefined : this.nodes.find((node) => node.path === path);
  }

  around(node: number): Node | undefined {
    return this.nodes[this.#parent[node] ?? -1];
  }

  /** The name in the text, which can start with a backslash. */
  written(instance: Instance) {
    const start = this.map.source(instance)?.range.start ?? -1;
    return this.#text[start] === "\\" ? `\\${instance.name}` : instance.name;
  }

  /** The name of a node after the names of the containers around it that have a row. */
  title(node: number) {
    let title = this.nodes[node]?.name ?? "";
    for (let around = this.#parent[node] ?? -1; around >= 0; around = this.#parent[around] ?? -1) {
      if (!this.isSplit(around)) title = `${this.nodes[around]?.name}.${title}`;
    }
    return title;
  }

  /** The name after the names of all containers around it but the top. */
  fullTitle(node: number) {
    let title = this.nodes[node]?.name ?? "";
    for (let around = this.#parent[node] ?? -1; around >= 0; around = this.#parent[around] ?? -1) {
      title = `${this.nodes[around]?.name}.${title}`;
    }
    return title;
  }

  /** Whether the map has rows for the registers in it, but none for the container. */
  isSplit(node: number) {
    return this.#flat[node] === 1 && (this.#end[node] ?? 0) > node + 1;
  }
}
