import { plugin as shadcn } from "@shadcn/lint";
import tsParser from "@typescript-eslint/parser";
import { defineConfig } from "eslint/config";
import svelteParser from "svelte-eslint-parser";
import rdlit from "./tools/eslint-rdlit-plugin.ts";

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
    },
  },
  {
    files: ["src/{features,routes}/**/*.svelte"],
    rules: { "rdlit/no-explanatory-text": "error", "rdlit/no-subtitle": "error" },
  },
  { files: ["src/routes/**/*.{svelte,ts}"], rules: { "rdlit/thin-route": "error" } },
  {
    // https://github.com/shadcn-ui/lint/blob/main/docs/rules/no-restyle.md#setup
    files: ["src/lib/ui/**"],
    rules: { "shadcn/no-restyle": "off", "shadcn/no-arbitrary-values": "off" },
  },
]);
