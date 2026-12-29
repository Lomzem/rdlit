import { resolve } from "node:path";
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
  reporter: [["list"], [resolve(import.meta.dirname, "scripts/playwright-shard.ts")]],
  use: { baseURL: url },
  projects: [
    { name: "chromium", use: { browserName: "chromium", channel: "chromium" } },
    // Firefox has no file handles, so a file is a copy and a save is a download.
    {
      name: "firefox",
      use: { browserName: "firefox" },
      testMatch: ["files.spec.ts", "keys.spec.ts", "menu.spec.ts"],
    },
  ],
  webServer: {
    command: `wrangler dev --ip 127.0.0.1 --port ${port} --persist-to .wrangler/app`,
    url,
  },
});
