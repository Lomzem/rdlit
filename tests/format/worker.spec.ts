import { expect, test, type Page } from "@playwright/test";

const WORKER = "**/_app/immutable/workers/*";
const ENGINE = "**/*.wasm";
const UNTIDY = "reg {field {} a;} r; // é";
const TIDY = "reg {\n    field {} a;\n} r; // é";

test.beforeEach(({ page }) => page.goto("/", { waitUntil: "networkidle" }));

async function formatted(page: Page) {
  const changes = await page.evaluate((text) => formatter.all(text), UNTIDY);
  if (typeof changes === "string") return changes;
  return changes.reduce(
    (text, { from, to, insert }) => text.slice(0, from) + insert + text.slice(to),
    UNTIDY,
  );
}

async function replaceNextWorker(page: Page, body: string) {
  await page.route(
    WORKER,
    async (route) => route.fulfill({ response: await route.fetch(), body }),
    {
      times: 1,
    },
  );
}

test("formats in a Worker, and leaves none behind", async ({ page }) => {
  expect(await formatted(page)).toBe(TIDY);
  await expect.poll(() => page.workers()).toEqual([]);
});

test("formats only the touched line", async ({ page }) => {
  const text = "reg {\n  field {} a;\n  field {} b;\n} r;\n";
  const from = text.indexOf("a;");
  const changes = await page.evaluate(
    ([source, at]) => formatter.touched(source, [{ from: at, to: at + 1 }]),
    [text, from] as const,
  );
  expect(changes).toEqual([{ from: 8, to: 8, insert: "  " }]);
});

test("a stuck Worker ends with a timeout and delays no other request", async ({ page }) => {
  await replaceNextWorker(page, "for (;;);");
  const stuck = page.evaluate(() => formatter.touched("", []));
  await page.waitForEvent("worker");
  const first = await Promise.race([stuck, formatted(page)]);
  expect(first).toBe(TIDY);
  expect(await stuck).toBe("timeout");
  await expect.poll(() => page.workers()).toEqual([]);
});

test("a Worker that crashes gives only an answer, and the next request works", async ({ page }) => {
  const pageErrors: Error[] = [];
  page.on("pageerror", (error) => pageErrors.push(error));
  const windowErrors = await page.evaluateHandle(() => {
    const messages: string[] = [];
    window.addEventListener("error", ({ message }) => messages.push(message));
    return messages;
  });
  await replaceNextWorker(page, "throw new Error()");
  expect(await formatted(page)).toBe("unavailable");
  expect(await formatted(page)).toBe(TIDY);
  expect(await windowErrors.jsonValue()).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("an engine that does not load gives an answer, and the next request loads it", async ({
  page,
}) => {
  await page.route(ENGINE, (route) => route.abort(), { times: 1 });
  expect(await formatted(page)).toBe("unavailable");
  expect(await formatted(page)).toBe(TIDY);
});

test("requests at the same time share one load", async ({ page }) => {
  let downloads = 0;
  await page.route(ENGINE, async (route) => {
    downloads += 1;
    await route.continue();
  });
  const answers = await page.evaluate(() =>
    Promise.all(Array.from({ length: 10 }, () => formatter.all(""))),
  );
  expect(answers).toEqual(Array.from({ length: 10 }, () => []));
  expect(downloads).toBe(1);
});

test("requests at the same time share a failed load, and the next one works", async ({ page }) => {
  await page.route(ENGINE, (route) => route.abort(), { times: 1 });
  const answers = await page.evaluate(() =>
    Promise.all([formatter.all(""), formatter.touched("", [])]),
  );
  expect(answers).toEqual(["unavailable", "unavailable"]);
  expect(await formatted(page)).toBe(TIDY);
});

test("a retry right after a failed load loads again", async ({ page }) => {
  await page.route(ENGINE, (route) => route.abort(), { times: 1 });
  const answers = await page.evaluate(async () => [
    await formatter.all(""),
    await formatter.all(""),
  ]);
  expect(answers).toEqual(["unavailable", []]);
});

const BROKEN = {
  "does not start": () => {
    globalThis.Worker = new Proxy(Worker, {
      construct() {
        throw new DOMException("refused", "SecurityError");
      },
    });
  },
  "does not take its request": () => {
    globalThis.Worker = class extends Worker {
      override postMessage() {
        throw new DOMException("refused", "DataCloneError");
      }
    };
  },
  "sends an answer that nobody can read": () => {
    globalThis.Worker = class extends Worker {
      override postMessage() {
        this.dispatchEvent(new MessageEvent("messageerror"));
      }
    };
  },
};

for (const [name, breakWorkers] of Object.entries(BROKEN)) {
  test(`a Worker that ${name} is unavailable`, async ({ page }) => {
    await page.evaluate(breakWorkers);
    expect(await formatted(page)).toBe("unavailable");
  });
}

test("an engine that loads too slowly is there for a later request", async ({ page }) => {
  const { promise: allowed, resolve: allow } = Promise.withResolvers<void>();
  let downloads = 0;
  await page.route(ENGINE, async (route) => {
    downloads += 1;
    await allowed;
    await route.continue();
  });
  const touched = () => page.evaluate(() => formatter.touched("", []));
  expect(await touched()).toBe("timeout");
  const loaded = page.waitForResponse(ENGINE);
  allow();
  await (await loaded).finished();
  await expect.poll(touched).toEqual([]);
  expect(downloads).toBe(1);
});
