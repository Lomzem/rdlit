import { defineConfig } from "@playwright/test";

/** Two checkouts can run their tests at the same time on different ports. */
const port = process.env.PORT ?? "4173";
const url = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "tests",
  testMatch: "*.spec.ts",
  testIgnore: ["base/**", "documents/**", "format/**"],
  fullyParallel: true,
  forbidOnly: true,
  reporter: "list",
  use: { baseURL: url, channel: "chromium" },
  webServer: {
    command: `wrangler dev --ip 127.0.0.1 --port ${port} --persist-to .wrangler/app`,
    url,
  },
});
