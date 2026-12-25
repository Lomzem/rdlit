import { defineConfig } from "@playwright/test";

const PORT = process.env.PORT ?? 4273;
const url = `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: ".",
  outputDir: "../../test-results/documents",
  fullyParallel: true,
  forbidOnly: true,
  reporter: "list",
  workers: process.env.CI ? "100%" : "50%",
  use: { baseURL: url },
  projects: [
    { name: "chromium", use: { channel: "chromium" } },
    { name: "firefox", use: { browserName: "firefox" } },
  ],
  webServer: { command: `bun ${import.meta.dirname}/serve.ts ${PORT}`, url },
});
