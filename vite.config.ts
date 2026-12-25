import adapter from "@sveltejs/adapter-static";
import { sveltekit } from "@sveltejs/kit/vite";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

const KIT_ANNOUNCER_STYLE = "sha256-S8qMpvofolR8Mpjy4kQvEm7m1q8clzU4dfDH0AmvZjo=";

export const kit = {
  compilerOptions: {
    runes: ({ filename }) => (filename.split(/[/\\]/).includes("node_modules") ? undefined : true),
  },
  adapter: adapter({ fallback: "404.html" }),
  csp: {
    mode: "hash",
    directives: {
      "default-src": ["none"],
      // The page compiles WebAssembly for its Workers, which may load nothing: see static/_headers.
      "script-src": ["self", "wasm-unsafe-eval"],
      "style-src": ["self"],
      "style-src-attr": ["unsafe-hashes", KIT_ANNOUNCER_STYLE],
      "img-src": ["self", "data:"],
      "font-src": ["self"],
      "connect-src": ["self"],
      "worker-src": ["self"],
      "manifest-src": ["self"],
      "object-src": ["none"],
      "base-uri": ["none"],
      "form-action": ["none"],
    },
  },
} satisfies Parameters<typeof sveltekit>[0];

export default defineConfig({ plugins: [tailwindcss(), sveltekit(kit)] });
