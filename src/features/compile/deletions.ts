import {
  walkSyntax,
  type Analysis,
  type AssignmentNode,
  type EditCommand,
  type InstanceNode,
  type Project,
} from "@lomzem/rdl";

type Range = InstanceNode["range"];

interface Assigned {
  readonly node: AssignmentNode;
  /** Where the names in its target are declared. */
  readonly names: readonly number[];
  /** The same for what its value refers to. */
  readonly used: readonly number[];
}

/** The assignments to something inside another declaration, such as `Q1.LEVEL->reset = 7`. */
export function assignmentsIn({ documents }: Project, analysis: Analysis): readonly Assigned[] {
  if (analysis.status === "failed" || !documents.some(({ text }) => text.includes("->"))) return [];
  const { references } = analysis;
  const nodes = documents.flatMap((document) => [...walkSyntax(document)]);
  const assignments = nodes.filter(
    (node): node is AssignmentNode => node.kind === "assignment" && node.targetRange !== undefined,
  );
  const sorted = references.toSorted((one, other) => one.range.start - other.range.start);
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

/**
 * Deletes instances with the assignments to them, which mean nothing alone. Gives a short reason if
 * something else needs one of them.
 */
export function deletionOf(
  project: Project,
  analysis: Analysis,
  targets: readonly InstanceNode[],
): readonly EditCommand[] | string {
  const names = new Set(targets.flatMap(({ nameRange }) => nameRange?.start ?? []));
  const isGone = (place: number) => names.has(place);
  const all = assignmentsIn(project, analysis);
  const assigned = all.filter((one) => one.names.some(isGone));
  const user = all.find((one) => !assigned.includes(one) && one.used.some(isGone));
  if (user) return `Used by ${user.node.target ?? user.node.property}`;

  const gone = [...targets, ...assigned.map(({ node }) => node)];
  return gone.map((target) => ({ kind: "delete", target }));
}

/** The start of each name that an assignment from outside refers to, in the order of the text. */
export function assignedNames(project: Project, analysis: Analysis): readonly number[] {
  return assignmentsIn(project, analysis)
    .flatMap(({ names }) => [...new Set(names)])
    .toSorted((one, other) => one - other);
}
