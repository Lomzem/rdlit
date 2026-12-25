import type { Instance, RegisterMap } from "@lomzem/rdl";
import type { MapEdit } from "./edits.ts";

/** Names an instance by the place that makes it. One macro can make several at one place. */
function placeOf(start: number, name: string) {
  return `${start} ${name}`;
}

type Placed = Pick<RegisterMap, "roots" | "source" | "definition">;

/** What the edits change on purpose, by its place in the old text. */
interface Meant {
  readonly moved: ReadonlySet<string>;
  readonly deleted: ReadonlySet<string>;
  readonly added: ReadonlySet<string>;
  /** What moves with an edit, as the user knows: how many, by the path of the first. */
  readonly also: ReadonlyMap<string, number>;
}

function meantBy(edits: readonly MapEdit[]): Meant {
  const placesOf = (kinds: readonly MapEdit["kind"][]) =>
    new Set(
      edits.flatMap(({ kind, at }) =>
        at && kinds.includes(kind) ? [placeOf(at.own.from, at.name)] : [],
      ),
    );
  return {
    moved: placesOf(["offset", "bits"]),
    deleted: placesOf(["delete"]),
    added: new Set(
      edits.flatMap((edit) =>
        edit.kind === "addField" || edit.kind === "addRegister" ? [edit.name] : [],
      ),
    ),
    also: new Map(
      edits.flatMap((edit) =>
        (("also" in edit && edit.also) || []).map(({ path, count }) => [path, count] as const),
      ),
    ),
  };
}

/** The declaration starts at the instance, or at its type if that is inline. */
function isAt(places: ReadonlySet<string>, map: Placed, instance: Instance) {
  const { name } = instance;
  const [source, definition] = [map.source(instance), map.definition(instance)];
  const [start = -1, from = -1] = [source?.range.start, definition?.range.start];
  const isInline = from <= start && start < (definition?.range.end ?? 0);
  return places.has(placeOf(isInline ? from : start, name));
}

function isMoved(before: Instance, after: Instance) {
  if (before.kind === "signal" || after.kind === "signal") return false;
  if (before.kind === "field" && after.kind === "field") {
    return before.msb !== after.msb || before.lsb !== after.lsb;
  }
  if (before.kind === "field" || after.kind === "field") return true;
  if (before.address !== after.address) return true;
  return before.dimensions.length > 0 && before.stride !== after.stride;
}

function strayIn(
  map: Placed,
  before: readonly Instance[],
  after: readonly Instance[],
  meant: Meant,
): string | undefined {
  if (before === after) return undefined;
  const kept = before.filter((one) => !isAt(meant.deleted, map, one));
  const names = new Set(kept.map(({ name }) => name));
  const same = after.filter(({ name }) => !meant.added.has(name) || names.has(name));
  /** How many of the next ones the user knows. */
  let told = 0;
  for (const [index, one] of kept.entries()) {
    const other = same[index];
    if (one.kind !== "signal") told -= 1;
    if (one === other || isAt(meant.moved, map, one)) continue;
    if (!other) return one.name;
    if (isMoved(one, other)) {
      // The library starts a path with the file's own map.
      if (told <= 0) told = meant.also.get(one.path.slice(one.path.indexOf(".") + 1)) ?? 0;
      if (told > 0) continue;
      return one.name;
    }
    const stray = strayIn(map, one.children, other.children, meant);
    if (stray !== undefined) return stray;
  }
  return undefined;
}

/**
 * The name of something that the edits move without a word to the user, or `undefined`. An address or
 * a bit range that the text leaves out follows from what stands before it.
 */
export function strayOf(
  before: Placed,
  after: Pick<RegisterMap, "roots">,
  edits: readonly MapEdit[],
) {
  return strayIn(before, before.roots, after.roots, meantBy(edits));
}
