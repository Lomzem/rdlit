import type { Instance, RegisterMap } from "@lomzem/rdl";
import type { MapEdit } from "./edits.ts";

type Placed = Pick<RegisterMap, "roots" | "source" | "definition">;

/** What the edits change on purpose. The numbers are the starts of declarations in the old text. */
interface Meant {
  readonly moved: ReadonlySet<number>;
  readonly deleted: ReadonlySet<number>;
  readonly added: ReadonlySet<string>;
}

function meantBy(edits: readonly MapEdit[]): Meant {
  const startsOf = (kinds: readonly MapEdit["kind"][]) =>
    new Set(edits.flatMap(({ kind, at }) => (at && kinds.includes(kind) ? [at.own.from] : [])));
  return {
    moved: startsOf(["offset", "bits"]),
    deleted: startsOf(["delete"]),
    added: new Set(
      edits.flatMap((edit) =>
        edit.kind === "addField" || edit.kind === "addRegister" ? [edit.name] : [],
      ),
    ),
  };
}

/** The declaration starts at the instance, or at its type if that is inline. */
function isAt(starts: ReadonlySet<number>, map: Placed, instance: Instance) {
  const [source, definition] = [map.source(instance), map.definition(instance)];
  const [start = -1, from = -1] = [source?.range.start, definition?.range.start];
  const isInline = from <= start && start < (definition?.range.end ?? 0);
  return starts.has(isInline ? from : start);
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
  for (const [index, one] of kept.entries()) {
    const other = same[index];
    if (one === other || isAt(meant.moved, map, one)) continue;
    if (!other || isMoved(one, other)) return one.name;
    const stray = strayIn(map, one.children, other.children, meant);
    if (stray !== undefined) return stray;
  }
  return undefined;
}

/**
 * The name of something that the edits move by accident, or `undefined`. An address or a bit range
 * that the text leaves out follows from what stands before it.
 */
export function strayOf(
  before: Placed,
  after: Pick<RegisterMap, "roots">,
  edits: readonly MapEdit[],
) {
  return strayIn(before, before.roots, after.roots, meantBy(edits));
}
