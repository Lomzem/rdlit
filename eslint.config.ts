import { plugin as shadcn } from "@shadcn/lint";
import tsParser from "@typescript-eslint/parser";
import { defineConfig } from "eslint/config";
import svelteParser from "svelte-eslint-parser";

export default defineConfig([
  {
    files: ["src/**/*.svelte", "src/**/*.ts"],
    plugins: { shadcn },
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
    // The components own their styles, so they can set what pages cannot.
    files: ["src/lib/ui/**"],
    rules: { "shadcn/no-restyle": "off", "shadcn/no-arbitrary-values": "off" },
  },
]);
