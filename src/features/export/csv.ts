import type { AddressableInstance, FieldInstance, Instance, RegisterMap } from "@lomzem/rdl";
import { memberOf, resetSourceOf, softwareOf } from "#features/compile";

/** A spreadsheet takes this many rows below the row with the names. */
export const MOST_ROWS = 2 ** 20 - 1;
const COLUMNS = "Register,Address,Field,Bits,SW,HW,Reset";
const LINE_END = "\r\n";

interface Row {
  readonly name: string;
  readonly address: bigint;
}

function hex(value: bigint) {
  return `0x${value.toString(16).toUpperCase()}`;
}

/** The indices of each element of an array. The last one changes first. */
function indicesOf([size, ...inner]: readonly bigint[]): readonly string[] {
  if (size === undefined) return [""];
  const rest = indicesOf(inner);
  return Array.from({ length: Number(size) }, (_, index) =>
    rest.map((indices) => `[${index}]${indices}`),
  ).flat();
}

function elementsOf(instance: AddressableInstance): readonly Row[] {
  return indicesOf(instance.dimensions).map((indices, element) => ({
    name: instance.name + indices,
    address: instance.address + (instance.stride ?? 0n) * BigInt(element),
  }));
}

function isField(instance: { readonly kind: string }): instance is FieldInstance {
  return instance.kind === "field";
}

function cellsOf(field: FieldInstance) {
  const { name, msb, lsb, reset } = field;
  return [
    name,
    msb === lsb ? `${msb}` : `${msb}:${lsb}`,
    softwareOf(field).code,
    memberOf(field, "hw") ?? "rw",
    reset === undefined ? resetSourceOf(field) : hex(reset),
  ].join(",");
}

function rowCount({ children, dimensions }: AddressableInstance): number {
  const inside = children.reduce((sum, child) => {
    if (child.kind === "signal") return sum;
    return sum + (child.kind === "field" ? 1 : rowCount(child));
  }, 0);
  return dimensions.reduce((count, size) => count * Number(size), inside);
}

/** The instances with rows. An array of a memory without fields can have any number of elements. */
function withRows(instances: readonly Instance[]) {
  return instances.filter((child) => "address" in child).filter((child) => rowCount(child) > 0);
}

/**
 * One row for each field of each register, by address, or `undefined` for more rows than a
 * spreadsheet takes. The library has no such table.
 */
export function toCsv({ roots }: RegisterMap): string | undefined {
  const rows: { readonly address: bigint; readonly text: string }[] = [];

  /** Adds the registers in one element, whose first element is what the library describes. */
  function add(instance: AddressableInstance, path: string, distance: bigint) {
    const fields = instance.kind === "reg" ? instance.children.filter(isField).map(cellsOf) : [];
    const inner = withRows(instance.children);
    for (const element of elementsOf(instance)) {
      const name = path + element.name;
      const address = element.address + distance;
      const shift = address - instance.address;
      for (const cells of fields) rows.push({ address, text: `${name},${hex(address)},${cells}` });
      for (const child of inner) add(child, `${name}.`, shift);
    }
  }

  const inside = withRows(roots.flatMap(({ children }) => children));
  if (inside.reduce((sum, child) => sum + rowCount(child), 0) > MOST_ROWS) return undefined;
  for (const child of inside) add(child, "", 0n);
  const sorted = rows.toSorted((a, b) => Number(a.address - b.address));
  return [COLUMNS, ...sorted.map(({ text }) => text), ""].join(LINE_END);
}
