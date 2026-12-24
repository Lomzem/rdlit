import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { Context, ESTree, Plugin, Visitor } from "@oxlint/plugins";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const BEFORE_ANY_DIRECTIVE = { line: 1, column: 0 };
const ROUTE_FILE = /^routes\/(?:.*\/)?\+[^/]+$/u;
const SHARED_FILE = /^lib\/(?:(?:hooks|ui)\/.+|[^/]+)$/u;
const APP_FILE = /^(?:app\.d|hooks(?:\.client)?|service-worker)\.ts$/u;
const FEATURE_FILE = /^features\/[^/]+\/.+$/u;
const LEGAL_FILES = [FEATURE_FILE, ROUTE_FILE, SHARED_FILE, APP_FILE];

function pathBelowSrc(filename: string, specifier: string): string[] | undefined {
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
    const [targetArea, dependency, ...inside] = pathBelowSrc(filename, node.value) ?? [];
    if (targetArea !== "features" || dependency === feature) return;
    if (area === "lib") {
      context.report({ node, message: "src/lib is shared code and cannot import a feature." });
    } else if (!/^(?:index\.[jt]s)?$/u.test(inside.join("/"))) {
      context.report({ node, message: `Import from "#features/${dependency}" instead.` });
    }
  }

  return {
    ImportDeclaration: ({ source }) => check(source),
    ImportExpression: ({ source }) => check(source),
    ExportNamedDeclaration: ({ source }) => check(source),
    ExportAllDeclaration: ({ source }) => check(source),
    TSImportType: ({ source }) => check(source),
  };
}

function featurePlacement(context: Context): Visitor {
  const file = relative(src, resolve(context.cwd, context.filename)).split(sep).join("/");
  return {
    Program(node) {
      if (file.startsWith("../") || LEGAL_FILES.some((legal) => legal.test(file))) return;
      context.report({ node, message: "Move this file to src/features/<feature>/." });
    },
  };
}

export default {
  meta: { name: "rdlit" },
  rules: {
    "feature-boundary": { create: featureBoundary },
    "feature-placement": { create: featurePlacement },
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
            context.report({
              loc: BEFORE_ANY_DIRECTIVE,
              message: `Remove the disable comment on line ${loc.start.line} and fix the violation.`,
            });
          }
        },
      }),
    },
  },
} satisfies Plugin;
