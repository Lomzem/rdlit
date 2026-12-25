import { toJson, type Instance, type RegisterMap } from "@lomzem/rdl";
import { Pieces } from "./pieces.ts";

type Properties = Instance["properties"];

/** The properties that one kind of instance has at one depth, in the order of the file. */
interface Layout {
  readonly names: readonly string[];
  /** For each name, the text of the values that the library shares between the instances. */
  readonly known: readonly Map<unknown, Uint8Array<ArrayBuffer>>[];
}

const encoder = new TextEncoder();

function compare(one: string, other: string) {
  if (one === other) return 0;
  return one < other ? -1 : 1;
}

/** What the text of the user sets has its own place in it, so nothing else shares it. */
function isPlaced(value: Properties[string] | undefined) {
  return value !== undefined && "provenance" in value && value.provenance !== undefined;
}

/** A line break and the indentation of a depth. */
function marginOf(depth: number) {
  return `\n${"  ".repeat(depth)}`;
}

/**
 * Writes what `toJson` gives, but never holds all of it. A field has almost sixty properties, and
 * most of them are defaults that the library shares, so their text is made once and then copied.
 * Each property has one line, because their values would fill most of the file with blanks.
 */
class Writer {
  readonly #map: RegisterMap;
  readonly #layouts = new Map<string, Layout>();
  readonly #pieces = new Pieces();

  constructor(map: RegisterMap) {
    this.#map = map;
  }

  /** The instance as the library writes it, but alone and only with these properties. */
  #encode(instance: Instance, properties: Properties) {
    const [encoded] = toJson({
      ...this.#map,
      roots: [{ ...instance, properties, children: [] }],
    }).roots;
    return encoded;
  }

  #layoutOf(properties: Properties, depth: number): Layout {
    const names = Object.keys(properties);
    const key = `${depth} ${names.join(" ")}`;
    const layout = this.#layouts.get(key) ?? {
      names: names.toSorted(compare),
      known: names.map(() => new Map()),
    };
    this.#layouts.set(key, layout);
    return layout;
  }

  #writeProperties(instance: Instance, depth: number) {
    const { properties } = instance;
    const { names, known } = this.#layoutOf(properties, depth);
    const isFresh = (name: string, index: number) => !known[index]?.has(properties[name]);
    const fresh = new Set(names.filter(isFresh));
    const values = Object.entries(properties).filter(([name]) => fresh.has(name));
    const encoded = this.#encode(instance, Object.fromEntries(values))?.properties;
    const margin = marginOf(depth + 1);
    for (const [index, name] of names.entries()) {
      const value = properties[name];
      const bytes = known[index]?.get(value);
      if (bytes) {
        this.#pieces.add(bytes);
        continue;
      }
      const start = `${index === 0 ? "{" : ","}${margin}${JSON.stringify(name)}: `;
      const text = start + JSON.stringify(encoded?.[name]);
      this.#pieces.write(text);
      if (!isPlaced(value)) known[index]?.set(value, encoder.encode(text));
    }
    this.#pieces.write(names.length > 0 ? `${marginOf(depth)}}` : "{}");
  }

  #writeInstance(instance: Instance, depth: number) {
    const inner = marginOf(depth + 1);
    const text = JSON.stringify(this.#encode(instance, {}), undefined, 2);
    // Only a key can follow a line break, because a text has none in JSON.
    const [head = "", rest = ""] = text.split('\n  "properties": {}');
    const [middle = "", end = ""] = rest.split('\n  "children": []');
    const indented = (part: string) => part.replaceAll("\n", marginOf(depth));
    this.#pieces.write(`${indented(head)}${inner}"properties": `);
    this.#writeProperties(instance, depth + 1);
    this.#pieces.write(`${indented(middle)}${inner}"children": `);
    this.#writeInstances(instance.children, depth + 1);
    this.#pieces.write(indented(end));
  }

  #writeInstances(instances: readonly Instance[], depth: number) {
    const inner = marginOf(depth + 1);
    const sorted = instances.toSorted((one, other) => compare(one.path, other.path));
    for (const [index, instance] of sorted.entries()) {
      this.#pieces.write((index === 0 ? "[" : ",") + inner);
      this.#writeInstance(instance, depth + 1);
    }
    this.#pieces.write(sorted.length > 0 ? `${marginOf(depth)}]` : "[]");
  }

  file() {
    const text = JSON.stringify(toJson({ ...this.#map, roots: [] }), undefined, 2);
    const [head = "", end = ""] = text.split('\n  "roots": []');
    this.#pieces.write(`${head}\n  "roots": `);
    this.#writeInstances(this.#map.roots, 1);
    this.#pieces.write(`${end}\n`);
    return this.#pieces.file("application/json");
  }
}

export function toJsonFile(map: RegisterMap) {
  return new Writer(map).file();
}
