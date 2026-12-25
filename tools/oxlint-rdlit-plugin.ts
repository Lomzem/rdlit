import { dirname, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import type { ESTree, Plugin } from "@oxlint/plugins";

interface Context {
  cwd: string;
  filename: string;
  report(problem: { node: ESTree.Node; message: string }): void;
}

const src = fileURLToPath(new URL("../src/", import.meta.url));
const BEFORE_ANY_DIRECTIVE = { line: 1, column: 0 };
const ROUTE_FILE = /^routes\/(?:.*\/)?\+[^/]+$/u;
const SHARED_FILE = /^lib\/(?:(?:hooks|ui)\/.+|[^/]+)$/u;
const APP_FILE = /^(?:app\.d|hooks(?:\.client)?|service-worker)\.ts$/u;
const FEATURE_FILE = /^features\/[^/]+\/.+$/u;
const LEGAL_FILES = [FEATURE_FILE, ROUTE_FILE, SHARED_FILE, APP_FILE];

function pathBelowSrc(filename: string, specifier: string): string[] {
  if (/^#(?:features|lib)\//u.test(specifier)) return below(resolve(src, specifier.slice(1)));
  return specifier.startsWith(".") ? below(resolve(dirname(filename), specifier)) : [];
}

function below(path: string) {
  return relative(src, path).split(sep);
}

function staticText(node: ESTree.Node | null | undefined): string | undefined {
  if (node?.type === "Literal" && typeof node.value === "string") return node.value;
  if (node?.type !== "TemplateLiteral" || node.expressions.length > 0) return undefined;
  return node.quasis[0]?.value.cooked ?? undefined;
}

function isImportMeta(node: ESTree.Node | undefined, property: string) {
  return (
    node?.type === "MemberExpression" &&
    node.object.type === "MetaProperty" &&
    node.property.type === "Identifier" &&
    node.property.name === property
  );
}

function featureBoundary(context: Context) {
  const filename = resolve(context.cwd, context.filename);
  const [area = "", owner, ...rest] = below(filename);
  const feature = area === "features" && rest.length > 0 ? owner : undefined;

  function check(node: ESTree.Node | null | undefined) {
    const text = staticText(node);
    if (!node || text === undefined) return;
    const [targetArea, dependency, ...inside] = pathBelowSrc(filename, text);
    if (targetArea !== "features" || dependency === feature) return;
    if (area === "lib") {
      context.report({ node, message: "src/lib is shared code and cannot import a feature." });
    } else if (!/^(?:index\.ts)?$/u.test(inside.join("/"))) {
      context.report({ node, message: `Import from "#features/${dependency}" instead.` });
    }
  }

  return {
    ImportDeclaration: ({ source }: ESTree.ImportDeclaration) => check(source),
    ImportExpression: ({ source }: ESTree.ImportExpression) => check(source),
    ExportNamedDeclaration: ({ source }: ESTree.ExportNamedDeclaration) => check(source),
    ExportAllDeclaration: ({ source }: ESTree.ExportAllDeclaration) => check(source),
    TSImportType: ({ source }: ESTree.TSImportType) => check(source),
    NewExpression({ callee, arguments: [path, base] }: ESTree.NewExpression) {
      if (callee.type !== "Identifier" || callee.name !== "URL") return;
      if (isImportMeta(base, "url")) check(path);
    },
    CallExpression(node: ESTree.CallExpression) {
      if (!isImportMeta(node.callee, "glob")) return;
      context.report({ node, message: "Import each file by name instead of import.meta.glob." });
    },
  };
}

function featurePlacement(context: Context) {
  const file = below(resolve(context.cwd, context.filename)).join("/");
  return {
    Program(node: ESTree.Program) {
      if (file.startsWith("../")) return;
      if (/(?:js|[jt]sx)$/u.test(file)) {
        context.report({ node, message: "Rename this file to .ts." });
      } else if (!LEGAL_FILES.some((legal) => legal.test(file))) {
        context.report({ node, message: "Move this file to src/features/<feature>/." });
      }
    },
  };
}

/** The policy in static/_headers covers only the scripts that Vite bundles from this form. */
function workerFile(context: Context) {
  const message = 'Use new Worker(new URL("./file.ts", import.meta.url)).';

  function checkImport(node: ESTree.Node | null | undefined) {
    if (node && /[?&](?:shared)?worker\b/u.test(staticText(node) ?? "")) {
      context.report({ node, message });
    }
  }

  return {
    ImportDeclaration: ({ source }: ESTree.ImportDeclaration) => checkImport(source),
    ImportExpression: ({ source }: ESTree.ImportExpression) => checkImport(source),
    ExportNamedDeclaration: ({ source }: ESTree.ExportNamedDeclaration) => checkImport(source),
    ExportAllDeclaration: ({ source }: ESTree.ExportAllDeclaration) => checkImport(source),
    NewExpression(node: ESTree.NewExpression) {
      const { callee } = node;
      const [script] = node.arguments;
      const property = callee.type === "MemberExpression" ? callee.property : callee;
      const name = property.type === "Identifier" ? property.name : staticText(property);
      if (!/^(?:Shared)?Worker$/u.test(name ?? "")) return;
      const bundled =
        callee.type === "Identifier" &&
        script?.type === "NewExpression" &&
        script.callee.type === "Identifier" &&
        script.callee.name === "URL" &&
        staticText(script.arguments[0])?.startsWith("./") &&
        isImportMeta(script.arguments[1], "url");
      if (!bundled) context.report({ node, message });
    },
  };
}

export default {
  meta: { name: "rdlit" },
  rules: {
    "worker-file": { create: workerFile },
    "feature-boundary": { create: featureBoundary },
    "feature-placement": { create: featurePlacement },
    "no-try": {
      create: (context: Context) => ({
        TryStatement(node: ESTree.TryStatement) {
          context.report({ node, message: "Use Effect.try or Effect.tryPromise." });
        },
      }),
    },
    "no-throw": {
      create: (context: Context) => ({
        ThrowStatement(node: ESTree.ThrowStatement) {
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
