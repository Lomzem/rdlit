import type { ESLint, Rule } from "eslint";
import type { Program } from "estree";
import type { AST } from "svelte-eslint-parser";
import code from "./oxlint-rdlit-plugin.ts";

type Markup =
  | AST.SvelteProgram["body"][number]
  | AST.SvelteIfBlock
  | AST.SvelteElseBlock
  | AST.SvelteAwaitPendingBlock
  | AST.SvelteAwaitThenBlock
  | AST.SvelteAwaitCatchBlock;
type Expression = AST.SvelteMustacheTag["expression"];
type Attribute = AST.SvelteStartTag["attributes"][number];
type ModuleStatement = Program["body"][number];
type Report = (node: Pick<Markup | Attribute, "loc">, message: string) => void;

const MAX_LABEL_WORDS = 4;
const KEYS_IN_BRACKETS = /\([^\s()]+\+[^\s()]+\)/gu;
const INLINE = new Set(["a", "abbr", "b", "code", "em", "i", "mark", "span", "strong", "u"]);
const TEXT_ATTRIBUTE = /^(?:label|title|placeholder|alt|text|aria-label|.*description)$/iu;
const DESCRIPTION = /description$/iu;
const SUBTITLE = /(?:subtitle|subheading|tagline)$/iu;

// https://svelte.dev/docs/kit/page-options
const PAGE_OPTIONS = new Set(["prerender", "ssr", "csr", "trailingSlash", "config"]);

const REMOVE_TEXT = "Name the action in a label, heading, or button, or hide it with sr-only.";
const REMOVE_SUBTITLE = "Keep only the title.";
const TO_FEATURE = "in src/features/<feature>/ and render that feature here.";

function isSvelteProgram(ast: object): ast is AST.SvelteProgram {
  return "body" in ast && Array.isArray(ast.body);
}

function childrenOf(node: Markup): Markup[] {
  if (node.type === "SvelteAwaitBlock") {
    return [node.pending, node.then, node.catch].filter((part) => part !== null);
  }
  if (node.type === "SvelteIfBlock" || node.type === "SvelteEachBlock") {
    return node.else ? [...node.children, node.else] : node.children;
  }
  if (node.type === "SvelteScriptElement" || node.type === "SvelteStyleElement") return [];
  return "children" in node ? node.children : [];
}

function countWords(text: string) {
  return text.replace(KEYS_IN_BRACKETS, "").match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu)?.length ?? 0;
}

function wordsInExpression(expression: Expression): number {
  if (expression.type === "Literal") {
    return typeof expression.value === "string" ? countWords(expression.value) : 0;
  }
  if (expression.type === "TemplateLiteral") {
    return expression.quasis.reduce((sum, { value }) => sum + countWords(value.raw), 0);
  }
  if (expression.type === "ConditionalExpression") {
    const { consequent, alternate } = expression;
    return Math.max(wordsInExpression(consequent), wordsInExpression(alternate));
  }
  if (expression.type === "LogicalExpression") {
    return Math.max(wordsInExpression(expression.left), wordsInExpression(expression.right));
  }
  return 0;
}

function wordsIn(node: Markup | AST.SvelteLiteral): number {
  if (node.type === "SvelteText" || node.type === "SvelteLiteral") return countWords(node.value);
  if (node.type === "SvelteMustacheTag") return wordsInExpression(node.expression);
  if (node.type !== "SvelteElement" || !INLINE.has(nameOf(node)) || isHidden(node)) return 0;
  return node.children.reduce((sum, child) => sum + wordsIn(child), 0);
}

function nameOf({ name }: AST.SvelteElement): string {
  return name.type === "SvelteMemberExpressionName" ? name.property.name : name.name;
}

function isHidden({ startTag }: AST.SvelteElement) {
  return startTag.attributes.some(
    (attribute) =>
      attribute.type === "SvelteAttribute" &&
      attribute.key.name === "class" &&
      attribute.value.some(
        (part) => part.type === "SvelteLiteral" && part.value.split(/\s+/u).includes("sr-only"),
      ),
  );
}

function holdsNoLabel(element: AST.SvelteElement) {
  return isHidden(element) || nameOf(element) === "kbd";
}

function scriptStatements(program: AST.SvelteProgram) {
  return program.body.flatMap((node) => (node.type === "SvelteScriptElement" ? node.body : []));
}

function importedNames(program: AST.SvelteProgram) {
  return new Map(
    scriptStatements(program)
      .flatMap((node) => (node.type === "ImportDeclaration" ? node.specifiers : []))
      .flatMap((specifier) =>
        specifier.type === "ImportSpecifier" && specifier.imported.type === "Identifier"
          ? [[specifier.local.name, specifier.imported.name] as const]
          : [],
      ),
  );
}

function svelteRule(check: (program: AST.SvelteProgram, report: Report) => void): Rule.RuleModule {
  return {
    create: (context) => ({
      Program() {
        const { ast } = context.sourceCode;
        if (!isSvelteProgram(ast)) return;
        check(ast, ({ loc }, message) => context.report({ loc, message }));
      },
    }),
  };
}

function visit(
  nodes: Markup[],
  skip: (element: AST.SvelteElement) => boolean,
  callback: (node: Markup, siblings: Markup[]) => void,
) {
  for (const node of nodes) {
    if (node.type === "SvelteElement" && skip(node)) continue;
    callback(node, nodes);
    visit(childrenOf(node), skip, callback);
  }
}

function checkText(nodes: Markup[], report: Report) {
  const text = nodes.find(
    (node) =>
      (node.type === "SvelteText" || node.type === "SvelteMustacheTag") && wordsIn(node) > 0,
  );
  const words = nodes.reduce((sum, node) => sum + wordsIn(node), 0);
  if (text && words > MAX_LABEL_WORDS) {
    report(
      text,
      `Text of ${words} words explains the UI. Use at most ${MAX_LABEL_WORDS}. ${REMOVE_TEXT}`,
    );
  }
}

function checkAttributes(element: AST.SvelteElement, report: Report) {
  for (const attribute of element.startTag.attributes) {
    if (attribute.type !== "SvelteAttribute") continue;
    const { name } = attribute.key;
    if (!TEXT_ATTRIBUTE.test(name)) continue;
    const words = attribute.value.reduce((sum, part) => sum + wordsIn(part), 0);
    if (words > (DESCRIPTION.test(name) ? 0 : MAX_LABEL_WORDS)) {
      report(attribute, `"${name}" shows explanatory text. ${REMOVE_TEXT}`);
    }
  }
}

const noExplanatoryText = svelteRule((program, report) => {
  const imported = importedNames(program);
  checkText(program.body, report);
  visit(program.body, holdsNoLabel, (node) => {
    checkText(childrenOf(node), report);
    if (node.type !== "SvelteElement") return;
    checkAttributes(node, report);
    const name = nameOf(node);
    if (name === "p" || DESCRIPTION.test(imported.get(name) ?? name)) {
      report(node, `<${name}> holds explanatory text. ${REMOVE_TEXT}`);
    }
  });
});

function isHeading(node: Markup | undefined) {
  return node?.type === "SvelteElement" && /^h[1-6]$/u.test(nameOf(node)) && !isHidden(node);
}

const noSubtitle = svelteRule((program, report) => {
  const imported = importedNames(program);
  visit(program.body, isHidden, (node, siblings) => {
    if (node.type !== "SvelteElement") return;
    const name = nameOf(node);
    const previous = siblings
      .slice(0, siblings.indexOf(node))
      .findLast((sibling) => sibling.type !== "SvelteText" || sibling.value.trim() !== "");
    if (SUBTITLE.test(imported.get(name) ?? name) || (isHeading(node) && isHeading(previous))) {
      report(node, `<${name}> is a subtitle. ${REMOVE_SUBTITLE}`);
    }
    for (const attribute of node.startTag.attributes) {
      if (attribute.type === "SvelteAttribute" && SUBTITLE.test(attribute.key.name)) {
        report(attribute, `"${attribute.key.name}" is a subtitle. ${REMOVE_SUBTITLE}`);
      }
    }
  });
});

function isPageOption(statement: ModuleStatement) {
  if (statement.type !== "ExportNamedDeclaration") return false;
  const { declaration } = statement;
  return (
    declaration?.type === "VariableDeclaration" &&
    declaration.declarations.every(
      ({ id, init }) =>
        id.type === "Identifier" &&
        (id.name === "entries" ||
          (PAGE_OPTIONS.has(id.name) &&
            (init?.type === "Literal" || init?.type === "ObjectExpression"))),
    )
  );
}

function isPropsDeclaration(statement: ReturnType<typeof scriptStatements>[number]) {
  return (
    statement.type === "VariableDeclaration" &&
    statement.declarations.every(
      ({ init }) =>
        init?.type === "CallExpression" &&
        init.callee.type === "Identifier" &&
        init.callee.name === "$props",
    )
  );
}

const thinRouteComponent = svelteRule((program, report) => {
  for (const statement of scriptStatements(program)) {
    if (statement.type !== "ImportDeclaration" && !isPropsDeclaration(statement)) {
      report({ loc: statement.loc ?? program.loc }, `Put this logic ${TO_FEATURE}`);
    }
  }
  visit(
    program.body,
    (element) => nameOf(element) === "svelte:head",
    (node) => {
      if (node.type === "SvelteElement" && node.kind === "html") {
        report(node, `Put <${nameOf(node)}> ${TO_FEATURE}`);
      }
    },
  );
});

const thinRoute: Rule.RuleModule = {
  create: (context) =>
    context.filename.endsWith(".ts")
      ? {
          Program({ body }) {
            for (const node of body) {
              if (isPageOption(node)) continue;
              context.report({ node, message: `Export only page options. Put this ${TO_FEATURE}` });
            }
          },
        }
      : thinRouteComponent.create(context),
};

export default {
  rules: {
    "feature-boundary": code.rules["feature-boundary"],
    "feature-placement": code.rules["feature-placement"],
    "no-throw": code.rules["no-throw"],
    "no-try": code.rules["no-try"],
    "no-explanatory-text": noExplanatoryText,
    "no-subtitle": noSubtitle,
    "thin-route": thinRoute,
  },
} satisfies ESLint.Plugin;
