import { plugin as shadcn } from "@shadcn/lint";
import tsParser from "@typescript-eslint/parser";
import { defineConfig } from "eslint/config";
import svelteParser from "svelte-eslint-parser";
import rdlit from "./tools/eslint-rdlit-plugin.ts";

const NO_EFFECT =
  "Use $derived for computed state, an event handler to react to the user, or {@attach} to set up and clean up the DOM or a library.";
const BLOCK =
  ":matches(SvelteIfBlock[elseif=false], SvelteEachBlock, SvelteAwaitBlock, SvelteKeyBlock, SvelteSnippetBlock)";

export default defineConfig([
  {
    files: ["src/**/*.svelte", "src/**/*.ts", "src/**/*.svelte.js"],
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
    },
  },
  {
    files: ["src/**/*.svelte"],
    ignores: ["src/lib/ui/**"],
    rules: { "rdlit/no-explanatory-text": "error", "rdlit/no-subtitle": "error" },
  },
  {
    files: ["src/**/*.svelte", "src/**/*.svelte.{js,ts}"],
    rules: {
      "max-depth": ["error", 3],
      "max-nested-callbacks": ["error", 3],
      "no-nested-ternary": "error",
      "no-restricted-syntax": [
        "error",
        { selector: "CallExpression[callee.name='$effect']", message: NO_EFFECT },
        {
          selector:
            "CallExpression[callee.object.name='$effect'][callee.property.name=/^(pre|root)$/]",
          message: NO_EFFECT,
        },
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
