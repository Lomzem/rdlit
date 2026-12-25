import { once } from "node:events";
import { createServer } from "node:http";
import { expect, test, type Page } from "@playwright/test";

const WORKERS = "**/_app/immutable/workers/*";

/** Another site that welcomes every request. */
async function openSite() {
  const visits: string[] = [];
  const server = createServer(({ url = "" }, response) => {
    visits.push(url);
    response.setHeader("access-control-allow-origin", "*");
    response.setHeader("content-type", "text/javascript");
    response.end();
  });
  server.on("upgrade", ({ url = "" }, socket) => {
    visits.push(url);
    socket.destroy();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  const port = typeof address === "object" ? address?.port : undefined;
  return { url: `http://127.0.0.1:${port}`, visits, [Symbol.dispose]: () => server.close() };
}

async function reach(url: string) {
  return (await fetch(url)).status;
}

/** Runs in place of the Worker's own script. It tries each way out and answers when all ended. */
function leave(outside: string) {
  const ways = {
    settled: (target: EventTarget, ...events: string[]) =>
      new Promise<void>((resolve) => {
        for (const event of events) target.addEventListener(event, () => resolve());
      }),
  };
  const attempts: (() => Promise<unknown>)[] = [
    () => fetch(`${outside}/fetch`),
    () => fetch(`${outside}/no-cors`, { mode: "no-cors", method: "POST", body: "text" }),
    () => {
      const request = new XMLHttpRequest();
      request.open("GET", `${outside}/xhr`);
      const ended = ways.settled(request, "load", "error");
      request.send();
      return ended;
    },
    () => ways.settled(new EventSource(`${outside}/events`), "open", "error"),
    () => ways.settled(new WebSocket(`${outside.replace("http", "ws")}/socket`), "open", "error"),
    () => import(`${outside}/import`),
    async () => (await caches.open("test")).add(`${outside}/cache`),
    () => {
      const script = `fetch("${outside}/nested").finally(() => postMessage("ended"))`;
      return ways.settled(new Worker(`data:text/javascript,${script}`), "message", "error");
    },
  ];
  void Promise.allSettled(attempts.map(async (attempt) => attempt())).then(() =>
    globalThis.postMessage("tried"),
  );
}

async function runHostileWorker(page: Page, outside: string, policy: "as served" | "none") {
  await page.route(WORKERS, async (route) => {
    const response = await route.fetch();
    const headers = response.headers();
    if (policy === "none") delete headers["content-security-policy"];
    await route.fulfill({ response, headers, body: `(${leave.toString()})("${outside}")` });
  });
  await page.goto("/", { waitUntil: "networkidle" });
  expect(await page.evaluate(() => formatter.all(""))).toBe("tried");
}

test("a Worker cannot reach another site", async ({ page }) => {
  using outside = await openSite();
  await runHostileWorker(page, outside.url, "as served");
  expect(outside.visits).toEqual([]);
});

test("without its policy, a Worker could", async ({ page }) => {
  using outside = await openSite();
  await runHostileWorker(page, outside.url, "none");
  expect(outside.visits.toSorted()).toEqual([
    "/cache",
    "/events",
    "/fetch",
    "/import",
    "/nested",
    "/no-cors",
    "/socket",
    "/xhr",
  ]);
});

test("the Worker of the formatter cannot reach its own site", async ({ page, baseURL }) => {
  await page.goto("/", { waitUntil: "networkidle" });
  const started = page.waitForEvent("worker");
  await page.evaluate(() => {
    Worker.prototype.terminate = () => undefined;
    return formatter.all("");
  });
  const worker = await started;
  const url = `${baseURL}/favicon.svg`;
  expect(await page.evaluate(reach, url)).toBe(200);
  await expect(worker.evaluate(reach, url)).rejects.toThrow();
});
