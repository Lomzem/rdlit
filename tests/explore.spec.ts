import { spawn } from "node:child_process";
import { once } from "node:events";
import { chromium, expect, test } from "@playwright/test";

const SECONDS = 10;

// Instrumentation rewrites inline scripts, which breaks the hashes in the page's CSP,
// so Bombadil instruments script files only.
const OPTIONS = `--headless --no-sandbox --no-screenshots --instrument-javascript files
  --exit-on-violation --time-limit ${SECONDS}s`.split(/\s+/u);

test("Bombadil finds no violation", async ({ baseURL }, info) => {
  test.setTimeout(3 * SECONDS * 1000);
  const trace = ["--output-path", info.outputPath("trace")];
  const bombadil = spawn(
    "bombadil",
    ["browser", "test", ...OPTIONS, ...trace, String(baseURL), "tests/bombadil.ts"],
    { env: { ...process.env, CHROME: chromium.executablePath() }, stdio: "inherit" },
  );
  expect(await once(bombadil, "exit")).toEqual([0, null]);
});
