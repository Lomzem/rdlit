import { defineConfig } from "@playwright/test";

const PORT = process.env.PORT ?? "4373";
const url = `http://127.0.0.1:${PORT}`;
const root = `${import.meta.dirname}/../..`;

export default defineConfig({
  testDir: ".",
  outputDir: "../../test-results/base",
  fullyParallel: true,
  forbidOnly: true,
  reporter: "list",
  workers: process.env.CI ? "100%" : 4,
  use: { baseURL: url, channel: "chromium" },
  webServer: {
    command: `wrangler dev --assets .svelte-kit/base/build --ip 127.0.0.1 --port ${PORT} --inspector-port 0`,
    cwd: root,
    url,
  },
});
