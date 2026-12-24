import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Context, ESTree, Plugin, Visitor } from "@oxlint/plugins";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const SOURCE_DIRECTORIES = ["features", "lib", "routes"];

/** The path below src/ that an import names, or undefined for a package. */
function target(filename: string, specifier: string): string[] | undefined {
  if (specifier.startsWith(".")) {
    return relative(src, resolve(dirname(filename), specifier)).split(sep);
  }
  return /^#(?:features|lib)\//u.test(specifier) ? specifier.slice(1).split("/") : undefined;
}

function featureBoundary(context: Context): Visitor {
  const filename = resolve(context.cwd, context.filename);
  const [area = "", owner, ...rest] = relative(src, filename).split(sep);
  const feature = area === "features" && rest.length > 0 ? owner : undefined;

  function check(node: ESTree.Expression | null) {
    if (node?.type !== "Literal" || typeof node.value !== "string") return;
    const [targetArea, dependency, ...inside] = target(filename, node.value) ?? [];
    if (targetArea !== "features" || dependency === feature) return;
    if (area === "lib") {
      context.report({ node, message: "src/lib is shared code and cannot import a feature." });
    } else if (!/^(?:index\.[jt]s)?$/u.test(inside.join("/"))) {
      context.report({ node, message: `Import from "#features/${dependency}" instead.` });
    }
  }

  return {
    Program(node) {
      const misplaced =
        area === "features"
          ? feature === undefined
          : area !== ".." && owner !== undefined && !SOURCE_DIRECTORIES.includes(area);
      if (misplaced) {
        context.report({ node, message: "Move this file to src/features/<feature>/." });
      }
    },
    ImportDeclaration: ({ source }) => check(source),
    ImportExpression: ({ source }) => check(source),
    ExportNamedDeclaration: ({ source }) => check(source),
    ExportAllDeclaration: ({ source }) => check(source),
    TSImportType: ({ source }) => check(source),
  };
}

export default {
  meta: { name: "rdlit" },
  rules: {
    "feature-boundary": { create: featureBoundary },
    "no-try": {
      create: (context) => ({
        TryStatement(node) {
          context.report({ node, message: "Use Effect.try or Effect.tryPromise." });
        },
      }),
    },
    "no-throw": {
      create: (context) => ({
        ThrowStatement(node) {
          context.report({ node, message: "Return a typed failure with Effect.fail." });
        },
      }),
    },
    "no-disable-comment": {
      create: (context) => ({
        Program() {
          for (const { value, loc } of context.sourceCode.getAllComments()) {
            if (!/(?:oxlint|eslint)-disable/u.test(value)) continue;
            // Reported before any comment, so that a disable comment cannot hide the report.
            context.report({
              loc: { line: 1, column: 0 },
              message: `Remove the disable comment on line ${loc.start.line} and fix the violation.`,
            });
          }
        },
      }),
    },
  },
} satisfies Plugin;
