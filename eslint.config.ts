import { plugin as shadcn } from "@shadcn/lint";
import tsParser from "@typescript-eslint/parser";
import { defineConfig } from "eslint/config";
import svelteParser from "svelte-eslint-parser";
import rdlit from "./tools/eslint-rdlit-plugin.ts";

const NO_EFFECT = [
  "[callee.name='$effect']",
  "[callee.object.name='$effect'][callee.property.name=/^(pre|root)$/]",
].map((callee) => ({
  selector: `CallExpression${callee}`,
  message:
    "Use $derived for computed state, an event handler to react to the user, or {@attach} to set up and clean up the DOM or a library.",
}));
const BLOCK =
  ":matches(SvelteIfBlock[elseif=false], SvelteEachBlock, SvelteAwaitBlock, SvelteKeyBlock)";

export default defineConfig([
  {
    files: ["src/**/*.svelte", "src/**/*.ts"],
    plugins: { rdlit, shadcn },
    linterOptions: { noInlineConfig: true },
    settings: {
      shadcn: { componentImports: ["^#features/", "^\\./.*\\.svelte$"] },
    },
    rules: {
      "shadcn/no-restyle": ["error", { allow: ["layout"] }],
      "shadcn/no-raw-colors": "error",
      "shadcn/no-arbitrary-values": "error",
      "shadcn/no-inline-styles": "error",
      "shadcn/no-unknown-classes": "error",
      "shadcn/require-static-classes": "error",
    },
  },
  { files: ["src/**/*.ts"], languageOptions: { parser: tsParser } },
  {
    files: ["src/**/*.svelte"],
    languageOptions: { parser: svelteParser, parserOptions: { parser: tsParser } },
  },
  {
    files: ["src/**/*.svelte"],
    rules: {
      "rdlit/feature-boundary": "error",
      "rdlit/feature-placement": "error",
      "rdlit/no-throw": "error",
      "rdlit/no-try": "error",
      "rdlit/worker-file": "error",
    },
  },
  {
    files: ["src/**/*.svelte"],
    ignores: ["src/lib/ui/**"],
    rules: { "rdlit/no-explanatory-text": "error", "rdlit/no-subtitle": "error" },
  },
  {
    files: ["src/**/*.svelte.ts"],
    rules: { "no-restricted-syntax": ["error", ...NO_EFFECT] },
  },
  {
    files: ["src/**/*.svelte"],
    rules: {
      "max-depth": ["error", 3],
      "max-nested-callbacks": ["error", 3],
      "no-nested-ternary": "error",
      "no-restricted-syntax": [
        "error",
        ...NO_EFFECT,
        { selector: "TSAnyKeyword", message: "Use unknown or the real type." },
        {
          selector: Array.from({ length: 4 }, () => BLOCK).join(" "),
          message: "Extract a component. Blocks may nest 3 deep.",
        },
      ],
    },
  },
  { files: ["src/routes/**/*.{svelte,ts}"], rules: { "rdlit/thin-route": "error" } },
  {
    // https://github.com/shadcn-ui/lint/blob/main/docs/rules/no-restyle.md#setup
    files: ["src/lib/ui/**"],
    rules: { "shadcn/no-restyle": "off", "shadcn/no-arbitrary-values": "off" },
  },
]);
