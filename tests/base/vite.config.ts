import adapter from "@sveltejs/adapter-static";
import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite";
import { kit } from "../../vite.config.ts";

export default defineConfig({
  plugins: [
    sveltekit({
      ...kit,
      adapter: adapter({ pages: ".svelte-kit/base/build" }),
      files: { routes: "tests/base/routes" },
      outDir: ".svelte-kit/base",
    }),
  ],
});
