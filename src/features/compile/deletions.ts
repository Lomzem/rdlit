import {
  walkSyntax,
  type Analysis,
  type AssignmentNode,
  type EditCommand,
  type InstanceNode,
  type Project,
  type SyntaxNode,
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

/** The last two instances of each statement with more than one, such as `queue_t Q0, Q1;`. */
function lastPairs(nodes: readonly SyntaxNode[]) {
  const statements = new Map<number, InstanceNode[]>();
  for (const node of nodes) {
    if (node.kind === "component") statements.set(node.range.start, [...node.instances]);
    else if (node.kind === "instance" && node.typeRange) {
      const { start } = node.typeRange;
      const known = statements.get(start);
      if (known) known.push(node);
      else statements.set(start, [node]);
    }
  }
  return [...statements.values()].flatMap((all) => {
    const [previous, last] = all.slice(-2);
    return previous && last ? [{ previous, last }] : [];
  });
}

export interface Deletion {
  readonly commands: readonly EditCommand[];
  /** The library cannot take the last two out of one statement at once, so these wait for it. */
  readonly later: ReadonlySet<InstanceNode>;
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
  const all = assignmentsIn(project, analysis);
  const assigned = all.filter((one) => one.names.some(isGone));
  const user = all.find((one) => !assigned.includes(one) && one.used.some(isGone));
  if (user) return `Used by ${user.node.target ?? user.node.property}`;

  const nodes = project.documents.flatMap((document) => [...walkSyntax(document)]);
  const chosen = new Set(targets);
  const pairs = lastPairs(nodes).filter(
    ({ previous, last }) => chosen.has(previous) && chosen.has(last),
  );
  const later = new Set(pairs.map(({ last }) => last));
  const now = [
    ...targets.filter((target) => !later.has(target)),
    ...assigned.map(({ node }) => node),
  ];
  return { commands: now.map((target) => ({ kind: "delete", target })), later };
}

/** Deletes the instances with their names at these places. */
export function deletionAt(
  { documents }: Project,
  places: readonly number[],
): readonly EditCommand[] {
  const names = new Set(places);
  return documents
    .flatMap((document) => [...walkSyntax(document)])
    .filter((node) => node.kind === "instance" && names.has(node.nameRange?.start ?? -1))
    .map((target) => ({ kind: "delete", target }));
}

/** The start of each name that an assignment from outside refers to, in the order of the text. */
export function assignedNames(project: Project, analysis: Analysis): readonly number[] {
  return assignmentsIn(project, analysis)
    .flatMap(({ names }) => [...new Set(names)])
    .toSorted((one, other) => one - other);
}
