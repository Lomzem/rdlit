import { defineConfig } from "@playwright/test";

const url = "http://127.0.0.1:4373";

export default defineConfig({
  testDir: ".",
  outputDir: "../../test-results/format",
  fullyParallel: true,
  forbidOnly: true,
  reporter: "list",
  workers: process.env.CI ? "100%" : 3,
  use: { baseURL: url },
  projects: [
    {
      name: "chromium",
      use: {
        channel: "chromium",
        // The tests replace responses, and Chromium keeps such a script away from local servers.
        launchOptions: { args: ["--disable-features=LocalNetworkAccessChecks"] },
      },
    },
    { name: "firefox", use: { browserName: "firefox" } },
  ],
  webServer: {
    command:
      "wrangler dev --assets .svelte-kit/format-site --ip 127.0.0.1 --port 4373 --inspector-port 0 --persist-to .wrangler/format",
    cwd: "../..",
    url,
  },
});
