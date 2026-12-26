import type { Instance, RegisterMap } from "@lomzem/rdl";
import type { MapEdit } from "./edits.ts";
import { addressParts } from "./sheet.ts";

/** Names an instance by the place that makes it. One macro can make several at one place. */
function placeOf(start: number, name: string) {
  return `${start} ${name}`;
}

type Placed = Pick<RegisterMap, "roots" | "source" | "definition">;

/** What the edits change on purpose, by its place in the old text. */
interface Meant {
  /** With the offset where it has to be. */
  readonly moved: ReadonlyMap<string, bigint | undefined>;
  readonly deleted: ReadonlySet<string>;
  readonly added: ReadonlySet<string>;
  /** What moves with an edit, as the user knows: how many and how far, by the path of the first. */
  readonly also: ReadonlyMap<string, { readonly count: number; readonly distance: bigint }>;
  /** The new distances of the elements of arrays, by their paths. */
  readonly strides: ReadonlyMap<string, bigint>;
}

function meantBy(edits: readonly MapEdit[]): Meant {
  const told = edits.flatMap((edit) => ("also" in edit && edit.also) || []);
  return {
    moved: new Map(
      edits.flatMap((edit) => {
        if (edit.kind !== "offset" && edit.kind !== "bits") return [];
        const { from } = edit.at.own;
        const to = edit.kind === "offset" ? (edit.offset ?? edit.follows) : undefined;
        return [[placeOf(from, edit.at.name), to] as const];
      }),
    ),
    deleted: new Set(
      edits.flatMap(({ kind, at }) =>
        at && kind === "delete" ? [placeOf(at.own.from, at.name)] : [],
      ),
    ),
    added: new Set(
      edits.flatMap((edit) =>
        edit.kind === "addField" || edit.kind === "addRegister" ? [edit.name] : [],
      ),
    ),
    also: new Map(told.flatMap((one) => ("count" in one ? [[one.path, one] as const] : []))),
    strides: new Map(
      told.flatMap((one) => ("stride" in one ? [[one.path, one.stride] as const] : [])),
    ),
  };
}

/** The declaration starts at the instance, or at its type if that is inline. */
function placeIn(map: Placed, instance: Instance) {
  const { name } = instance;
  const [source, definition] = [map.source(instance), map.definition(instance)];
  const [start = -1, from = -1] = [source?.range.start, definition?.range.start];
  const isInline = from <= start && start < (definition?.range.end ?? 0);
  return placeOf(isInline ? from : start, name);
}

/** The offsets of an instance in two maps, or the bits of a field. */
interface Pair {
  readonly from: bigint;
  readonly to: bigint;
}

function placesOf(before: Instance, after: Instance, around: Pair): Pair | undefined {
  if (before.kind === "field" && after.kind === "field") {
    return { from: BigInt(before.lsb), to: BigInt(after.lsb) };
  }
  const isAddressed = "address" in before && "address" in after;
  if (!isAddressed) return undefined;
  return { from: before.address - around.from, to: after.address - around.to };
}

function size(distance: bigint) {
  return distance < 0n ? -distance : distance;
}

/** The distance of the elements of an array, or the bits of a field. */
function strideOf(instance: Instance) {
  if (instance.kind === "field") return BigInt(instance.width);
  return "stride" in instance && instance.dimensions.length > 0 ? instance.stride : undefined;
}

/** Something goes to another address than the page told. */
export function movedReason(name: string, address: bigint) {
  return `Moves ${name} to ${addressParts(address).join("")}`;
}

function reasonFor(after: Instance, isTold: boolean) {
  if (!isTold) return `Also moves ${after.name}`;
  if ("address" in after) return movedReason(after.name, after.address);
  return `Moves ${after.name} to bit ${lsbOf(after)}`;
}

/** The page named something that moves, and it does not. */
function staysReason(name: string) {
  return `${name} stays`;
}

function lsbOf(instance: Instance) {
  return instance.kind === "field" ? instance.lsb : 0;
}

interface Level {
  readonly map: Placed;
  readonly meant: Meant;
  /** The addresses of what is around. */
  readonly around: Pair;
  /** The told paths that the maps have as different instances. */
  readonly reached: Set<string>;
}

function strayIn(
  before: readonly Instance[],
  after: readonly Instance[],
  { map, meant, around, reached }: Level,
): string | undefined {
  if (before === after) return undefined;
  const hasEdits = meant.deleted.size > 0 || meant.moved.size > 0;
  const places = hasEdits ? before.map((one) => placeIn(map, one)) : [];
  const kept = before.filter((_, index) => !meant.deleted.has(places[index] ?? ""));
  const keptPlaces = places.filter((place) => !meant.deleted.has(place));
  const names = new Set(kept.map(({ name }) => name));
  const same = after.filter(({ name }) => !meant.added.has(name) || names.has(name));
  /** How many of the next ones the user knows, and how far they go. */
  let run = { count: 0, distance: 0n };
  for (const [index, one] of kept.entries()) {
    const other = same[index];
    if (one.kind !== "signal") run = { ...run, count: run.count - 1 };
    if (one === other) {
      if (run.count > 0) return staysReason(one.name);
      continue;
    }
    if (!other) return `Also moves ${one.name}`;
    const pair = placesOf(one, other, around);
    if (!pair) continue;
    const place = keptPlaces[index] ?? "";
    if (meant.moved.has(place)) {
      const to = meant.moved.get(place);
      if (to === undefined || to === pair.to) continue;
      return reasonFor(other, true);
    }
    const path = one.path.slice(one.path.indexOf(".") + 1);
    const distance = size(pair.to - pair.from);
    const isStretched = strideOf(one) !== strideOf(other);
    // The library starts a path with the file's own map.
    if (run.count <= 0) run = meant.also.get(path) ?? run;
    if (meant.also.has(path) || meant.strides.has(path)) reached.add(path);
    if (distance === 0n && run.count > 0) return staysReason(one.name);
    if (!isStretched && meant.strides.has(path)) return staysReason(one.name);
    if (distance > 0n && (run.count <= 0 || size(run.distance) !== distance)) {
      return reasonFor(other, run.count > 0);
    }
    if (isStretched && meant.strides.get(path) !== strideOf(other)) {
      return reasonFor(other, false);
    }
    const inner = "address" in one &&
      "address" in other && { from: one.address, to: other.address };
    const stray =
      inner && strayIn(one.children, other.children, { map, meant, around: inner, reached });
    if (stray) return stray;
  }
  return undefined;
}

/**
 * Why something moves that the user does not know, or does not go where the page told, or
 * `undefined`. An address or a bit range that the text leaves out follows from what stands before it.
 */
export function strayOf(
  before: Placed,
  after: Pick<RegisterMap, "roots">,
  edits: readonly MapEdit[],
) {
  const around = { from: 0n, to: 0n };
  const [meant, reached] = [meantBy(edits), new Set<string>()];
  const stray = strayIn(before.roots, after.roots, { map: before, meant, around, reached });
  if (stray !== undefined) return stray;
  // What did not change at all is the same instance, and nothing in it was compared.
  const still = [...meant.also.keys(), ...meant.strides.keys()].find((path) => !reached.has(path));
  return still === undefined ? undefined : staysReason(still.split(".").at(-1) ?? still);
}
