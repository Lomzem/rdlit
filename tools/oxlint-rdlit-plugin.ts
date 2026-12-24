import { dirname, join, relative, resolve, sep } from "node:path";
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
  const alias = /^[#$](?=(?:features|lib)\/)/u;
  if (alias.test(specifier)) return below(resolve(src, specifier.replace(alias, "")));
  if (specifier.startsWith("/")) return below(join(src, "..", specifier));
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

function reaches([area = "", dependency, ...inside]: string[]) {
  if (area === "lib" || area === "routes" || dependency === undefined) return "nothing";
  if (area === "**" || dependency === "**") return "inside";
  if (area !== "features" && !/[*?[{]/u.test(area)) return "nothing";
  return /^(?:index\.[jt]s)?$/u.test(inside.join("/")) ? "entry" : "inside";
}

function featureBoundary(context: Context) {
  const filename = resolve(context.cwd, context.filename);
  const [area = "", owner, ...rest] = below(filename);
  const feature = area === "features" && rest.length > 0 ? owner : undefined;

  function check(node: ESTree.Node | null | undefined, toPath = (text: string) => text) {
    const text = staticText(node);
    if (!node || text === undefined) return;
    const target = pathBelowSrc(filename, toPath(text));
    const own = target[0] === "features" && target[1] === feature;
    const reached = own ? "nothing" : reaches(target);
    if (area === "lib" && reached !== "nothing") {
      context.report({ node, message: "src/lib is shared code and cannot import a feature." });
    } else if (reached === "inside") {
      context.report({ node, message: 'Import from "#features/<feature>" instead.' });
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
      if (isImportMeta(base, "url")) check(path, (text) => text.replace(/^(?![./])/u, "./"));
    },
    CallExpression({ callee, arguments: [patterns] }: ESTree.CallExpression) {
      if (!isImportMeta(callee, "glob")) return;
      const list = patterns?.type === "ArrayExpression" ? patterns.elements : [patterns];
      for (const pattern of list) {
        if (!staticText(pattern)?.startsWith("!")) check(pattern);
      }
    },
  };
}

function featurePlacement(context: Context) {
  const file = below(resolve(context.cwd, context.filename)).join("/");
  return {
    Program(node: ESTree.Program) {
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
