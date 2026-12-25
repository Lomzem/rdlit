import {
  walkSyntax,
  type Analysis,
  type ExpressionSyntax,
  type Project,
  type SyntaxNode,
} from "@lomzem/rdl";

const WORDS = /"(?:\\.|[^"\\])*"|(?<before>->|::)?\s*(?<word>[A-Za-z_]\w*)/gsu;

interface Part {
  readonly text: string;
  readonly range: { readonly start: number; readonly end: number };
}

/** The parts of a declaration that can refer to another one. */
function expressionsOf(node: SyntaxNode): readonly (ExpressionSyntax | undefined)[] {
  if (node.kind === "assignment" || node.kind === "enumMember") {
    return [node.kind === "assignment" ? node.expression : node.value];
  }
  if (node.kind !== "instance") return [];
  const { reset, address, stride, alignment, bitRange, bitWidth, dimensions } = node;
  const values = node.arguments.map(({ value }) => value);
  return [reset, address, stride, alignment, bitRange?.msb, bitRange?.lsb, bitWidth].concat(
    dimensions,
    values,
  );
}

function partsOf(node: SyntaxNode): readonly Part[] {
  const own: Part[] = expressionsOf(node).filter((part) => part !== undefined);
  if (node.kind === "assignment" && node.target !== undefined && node.targetRange) {
    own.push({ text: node.target, range: node.targetRange });
  }
  return own;
}

/**
 * Whether the text uses this name at a place that the library did not read, for example in an
 * address map beside the shown one. The name of a property such as `reset` is no such use.
 */
export function hasUnreadUse({ documents }: Project, analysis: Analysis, name: string): boolean {
  if (analysis.status === "failed") return true;
  const read = new Set(analysis.references.map(({ range }) => range.start));
  const nodes = documents.flatMap((document) => [...walkSyntax(document)]);
  return nodes.flatMap(partsOf).some(({ text, range }) =>
    [...text.matchAll(WORDS)].some(({ index, 0: found, groups }) => {
      if (groups?.word !== name || groups.before !== undefined) return false;
      return !read.has(range.start + index + found.length - name.length);
    }),
  );
}
