import {
  walkSyntax,
  type Analysis,
  type AssignmentNode,
  type EditCommand,
  type InstanceNode,
  type Project,
} from "@lomzem/rdl";
import { findIn } from "./edits.ts";
import type { Names } from "./enum-facts.ts";
import { declarationOf } from "./instances.ts";
import type { Packed } from "./pack.ts";

type Range = InstanceNode["range"];

interface Assigned {
  readonly node: AssignmentNode;
  /** Where the names in its target are declared. */
  readonly names: readonly number[];
  /** The same for what its value refers to. */
  readonly used: readonly number[];
}

/** The assignments to something inside another declaration, such as `Q1.LEVEL->reset = 7`. */
function assignmentsIn(
  documents: Project["documents"],
  names: Pick<Names, "references">,
): readonly Assigned[] {
  const nodes = documents.flatMap((document) => [...walkSyntax(document)]);
  const assignments = nodes.filter(
    (node): node is AssignmentNode => node.kind === "assignment" && node.targetRange !== undefined,
  );
  // The library looks for the references only when something reads them, which takes long.
  if (assignments.length === 0) return [];
  const sorted = names.references.toSorted((one, other) => one.range.start - other.range.start);
  const starts = sorted.map(({ range }) => range.start);
  const declaredIn = (range: Range | undefined) => {
    if (!range) return [];
    const found: number[] = [];
    for (let at = firstFrom(starts, range.start); (starts[at] ?? range.end) < range.end; at += 1) {
      found.push(sorted[at]?.definition.start ?? -1);
    }
    return found;
  };
  return assignments.map((node) => ({
    node,
    names: declaredIn(node.targetRange),
    used: declaredIn(node.expression?.range),
  }));
}

/** The first place in a sorted list with a value of at least `least`. */
function firstFrom(list: readonly number[], least: number) {
  let [low, high] = [0, list.length];
  while (low < high) {
    const middle = (low + high) >>> 1;
    if ((list[middle] ?? 0) < least) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** How many assignments a deletion of these nodes takes with it. */
export function assignmentsTo({ map, documents, names, nodes }: Packed, places: readonly number[]) {
  const syntax = documents[0]?.nodes ?? [];
  const targets = new Set(
    places.flatMap((place) => {
      const node = nodes[place];
      if (!node) return [];
      const { own, type } = declarationOf(map, node);
      const found = findIn(syntax, {
        own: { from: own[0], to: own[1] },
        type: { from: type[0], to: type[1] },
        name: node.name,
      });
      return found?.instance.nameRange?.start ?? [];
    }),
  );
  if (targets.size === 0) return 0;
  const all = assignmentsIn(documents, names);
  return all.filter((one) => one.names.some((name) => targets.has(name))).length;
}

interface Deletion {
  readonly commands: readonly EditCommand[];
  /** How many of them delete an assignment. */
  readonly assignments: number;
}

/**
 * Deletes instances with the assignments to them, which mean nothing alone. Gives a short reason if
 * something else needs one of them.
 */
export function deletionOf(
  project: Project,
  analysis: Analysis,
  targets: readonly InstanceNode[],
): Deletion | string {
  const names = new Set(targets.flatMap(({ nameRange }) => nameRange?.start ?? []));
  const isGone = (place: number) => names.has(place);
  const all = analysis.status === "failed" ? [] : assignmentsIn(project.documents, analysis);
  const assigned = all.filter((one) => one.names.some(isGone));
  const user = all.find((one) => !assigned.includes(one) && one.used.some(isGone));
  if (user) return `Used by ${user.node.target ?? user.node.property}`;

  const gone = [...targets, ...assigned.map(({ node }) => node)];
  const commands = gone.map((target) => ({ kind: "delete", target }) as const);
  return { commands, assignments: assigned.length };
}
