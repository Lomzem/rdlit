import { defineConfig } from "@playwright/test";

const url = "http://127.0.0.1:4173";

export default defineConfig({
  testDir: "tests",
  testMatch: "*.spec.ts",
  testIgnore: "format/**",
  fullyParallel: true,
  forbidOnly: true,
  reporter: "list",
  use: { baseURL: url, channel: "chromium" },
  webServer: { command: "wrangler dev --ip 127.0.0.1 --port 4173 --persist-to .wrangler/app", url },
});
