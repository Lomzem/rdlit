import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "@playwright/test";
import { choose, load, pickFolder } from "./fixture.ts";
import { createLargeRepository, LARGE_FILE } from "./large.ts";

const RUNS = Number(process.env.RUNS ?? 7);
const PORT = process.env.PORT ?? "4374";
const BUILD = process.env.BUILD ?? ".svelte-kit/base/build";
const url = `http://127.0.0.1:${PORT}`;
const LIMITS = [
  ["text", 500],
  ["history", 1000],
  ["longestTask", 16],
  ["isCurrent", Infinity],
  ["textAgain", Infinity],
  ["commits", Infinity],
] as const;

const name = process.argv[2] ?? "large";
const file = process.argv[3] ?? LARGE_FILE;
// Chromium refuses the hidden directories of the user.
const directory = name.startsWith("/") ? name : join(tmpdir(), "rdlit-measure", name);
if (!existsSync(directory)) await createLargeRepository(directory);

const root = join(import.meta.dirname, "../..");
const options = ["dev", "--assets", BUILD, "--ip", "127.0.0.1", "--port", PORT];
const server = spawn(join(root, "node_modules/.bin/wrangler"), options, { cwd: root });
while (
  !(await fetch(url).then(
    ({ ok }) => ok,
    () => false,
  ))
)
  await Bun.sleep(100);

async function measure() {
  const browser = await chromium.launch({ channel: "chromium" });
  const page = await browser.newPage({ baseURL: url });
  page.on("pageerror", (error) => console.error(error));
  await load(page);
  await pickFolder(page, directory);
  const reason = await choose(page, directory, file);
  if (reason !== undefined) throw new Error(reason);
  const result = await page.evaluate(async (path) => {
    // The choice already started a Worker. A new one makes each run a cold start.
    await repository.close();
    const again = await repositories.known(await repositories.fileAt(folder, path));
    if (!again || typeof again === "string") throw new Error("The folder is not remembered");
    let longestTask = 0;
    let last = performance.now();
    const channel = new MessageChannel();
    channel.port1.addEventListener("message", () => {
      longestTask = Math.max(longestTask, performance.now() - last);
      last = performance.now();
      channel.port2.postMessage(undefined);
    });
    channel.port1.start();
    channel.port2.postMessage(undefined);
    const times = [performance.now()];
    const text = await again.read();
    times.push(performance.now());
    const history = await again.history({ ref: "HEAD" }, 20);
    times.push(performance.now());
    if ("value" in text) await again.isCurrent(text.value);
    times.push(performance.now());
    await again.read();
    times.push(performance.now());
    channel.port1.close();
    if (!("value" in text && "value" in history)) {
      throw new Error(JSON.stringify([text, history]));
    }
    const [first = 0, second = 0, third = 0, fourth = 0] = times
      .slice(1)
      .map((time, index) => time - (times[index] ?? 0));
    return {
      text: first,
      history: second,
      isCurrent: third,
      textAgain: fourth,
      longestTask,
      commits: history.value.length,
    };
  }, file);
  await browser.close();
  return result;
}

const runs = [];
for (let run = 0; run < RUNS; run += 1) runs.push(await measure());
server.kill();
for (const [key, limit] of LIMITS) {
  const values = runs.map((run) => run[key]).toSorted((a, b) => a - b);
  const shown = [values[Math.floor(values.length / 2)] ?? 0, values[0] ?? 0, values.at(-1) ?? 0];
  const [median = 0, least, most] = shown.map((value) => Math.round(value * 10) / 10);
  if (median > limit) process.exitCode = 1;
  console.log(`${median > limit ? "SLOW" : "ok  "} ${key}: ${median} [${least}, ${most}]`);
}
