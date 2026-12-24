import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium, expect, firefox, test, type Page } from "@playwright/test";
import type { DocumentId } from "#features/documents";

async function ready(page: Page) {
  await page.goto("/");
  await page.waitForFunction(() => "rdlit" in globalThis);
  return page;
}

/** SIGKILL to the browser and to every process that it started. */
async function killBrowserOf(profile: string) {
  const processes = (await readdir("/proc")).filter((name) => /^\d+$/u.test(name));
  for (const name of processes) {
    const command = await readFile(`/proc/${name}/cmdline`, "utf8").catch(() => "");
    if (command.includes(profile)) process.kill(Number(name), "SIGKILL");
  }
}

async function limitQuota(page: Page, quotaSize?: number) {
  const client = await page.context().newCDPSession(page);
  const { origin } = new URL(page.url());
  await client.send("Storage.overrideQuotaForOrigin", { origin, ...(quotaSize && { quotaSize }) });
}

test("a full quota shows, keeps the edits, and ends when there is room", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Only Chromium can change the quota of a page.");
  await ready(page);
  await limitQuota(page, 1);
  const full = await page.evaluate(async () => {
    globalThis.shared = await rdlit.open(new File(["text"], "full.rdl"));
    shared.insert(0, "kept ");
    return { flushed: await shared.flush(), view: shared.view(), text: shared.text() };
  });
  expect(full).toMatchObject({
    flushed: "StorageError:quota",
    view: { storage: { state: "unsaved", reason: "quota" }, access: "write" },
    text: "kept text",
  });

  // The browser asks only after the user did something on the page.
  await page.mouse.click(10, 10);
  const question = page.waitForEvent("dialog");
  void page.close({ runBeforeUnload: true });
  const dialog = await question;
  expect(dialog.type()).toBe("beforeunload");
  await dialog.dismiss();

  await limitQuota(page);
  await page.evaluate(() => rdlit.until(shared, ({ storage }) => storage.state === "saved"));
  const id = await page.evaluate(() => shared.view().id);
  await ready(page);
  expect(await page.evaluate(async (known) => (await rdlit.open(known)).text(), id)).toBe(
    "kept text",
  );
});

test("the writer stores everything again after the storage is deleted", async ({ page }) => {
  await ready(page);
  const id = await page.evaluate(async () => {
    const document = await rdlit.open(new File(["base"], "deleted.rdl"));
    document.insert(0, "one ");
    document.insert(0, "two ");
    document.undo();
    await document.flush();
    await new Promise((resolve) => {
      indexedDB.deleteDatabase("rdlit").addEventListener("success", resolve);
    });
    await rdlit.until(document, ({ storage }) => storage.state === "saved");
    return document.view().id;
  });
  await ready(page);
  const result = await page.evaluate(async (known) => {
    const document = await rdlit.open(known);
    const text = document.text();
    document.redo();
    const redone = document.text();
    document.undo();
    document.undo();
    return { text, redone, undone: document.text(), base: document.base() };
  }, id);
  expect(result).toEqual({
    text: "one base",
    redone: "two one base",
    undone: "base",
    base: "base",
  });
});

test("a newer version of the app can upgrade while an old tab keeps its edits", async ({
  page,
  context,
}) => {
  await ready(page);
  await page.evaluate(async () => {
    globalThis.shared = await rdlit.open(new File(["text"], "old.rdl"));
  });
  const newer = await ready(await context.newPage());
  const upgraded = await newer.evaluate(
    () =>
      new Promise((resolve) => {
        const opening = indexedDB.open("rdlit", 1000);
        opening.addEventListener("blocked", () => resolve("blocked"));
        opening.addEventListener("success", () => resolve("upgraded"));
      }),
  );
  expect(upgraded).toBe("upgraded");
  const old = await page.evaluate(async () => {
    shared.insert(0, "kept ");
    return { flushed: await shared.flush(), text: shared.text(), view: shared.view() };
  });
  expect(old).toMatchObject({
    flushed: "StorageError:blocked",
    text: "kept text",
    view: { storage: { state: "unsaved", reason: "blocked" } },
  });
});

test("an unfinished upgrade in another tab shows as blocked, and the edits are stored after it", async ({
  page,
  context,
}) => {
  const other = await ready(await context.newPage());
  await other.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const opening = indexedDB.open("rdlit", 1);
        // Without a reference the browser may collect the request and end its transaction.
        Object.assign(globalThis, { opening });
        opening.addEventListener("upgradeneeded", () => {
          const store = opening.result.createObjectStore("held");
          const keepOpen = () => store.count().addEventListener("success", keepOpen);
          keepOpen();
          resolve();
        });
      }),
  );
  await ready(page);
  const blocked = await page.evaluate(async () => {
    const file = new File(["text"], "known.rdl");
    globalThis.shared = await rdlit.open({ newFile: "new.rdl" });
    shared.insert(0, "kept");
    return { known: await rdlit.openOutcome(file), view: shared.view(), text: shared.text() };
  });
  expect(blocked).toMatchObject({
    known: "StorageError:blocked",
    view: { storage: { state: "unsaved", reason: "blocked" }, storedRevision: 0 },
    text: "kept",
  });
  await other.close();
  const stored = await page.evaluate(async () => {
    await rdlit.until(shared, ({ storage }) => storage.state === "saved");
    return shared.view().storedRevision;
  });
  expect(stored).toBe(1);
});

declare function acknowledged(count: number): void;

for (const delay of [60, 150, 400]) {
  test(`a killed browser keeps every acknowledged edit, after ${delay} ms`, async ({
    baseURL,
    browserName,
  }, info) => {
    const profile = await mkdtemp(join(info.project.outputDir, "../crash-"));
    const launch = () =>
      browserName === "firefox"
        ? firefox.launchPersistentContext(profile, info.project.use.launchOptions)
        : chromium.launchPersistentContext(profile, { channel: "chromium" });
    const context = await launch();
    const page = await context.newPage();
    await page.goto(String(baseURL));
    await page.waitForFunction(() => "rdlit" in globalThis);
    let last = 0;
    await page.exposeFunction("acknowledged", (count: number) => {
      last = Math.max(last, count);
    });
    const id = await page.evaluate(async () => {
      const document = await rdlit.open(new File(["start"], "crash.rdl"));
      globalThis.shared = document;
      return document.view().id;
    });
    await page.evaluate(() => {
      let edits = 0;
      shared.subscribe(({ view }) => {
        acknowledged(view.storedRevision);
      });
      const type = () => {
        for (let burst = 0; burst < 3; burst += 1) {
          edits += 1;
          shared.insert(shared.text().length, `;${edits}`);
        }
        setTimeout(type, 2);
      };
      type();
    });
    await page.waitForTimeout(delay);
    await killBrowserOf(profile);
    await context.close().catch(() => undefined);

    const again = await launch();
    const reopened = await again.newPage();
    await reopened.goto(String(baseURL));
    await reopened.waitForFunction(() => "rdlit" in globalThis);
    const recovered = await reopened.evaluate(async (known: DocumentId) => {
      const document = await rdlit.open(known);
      const { access, revision } = document.view();
      return { text: document.text(), access, revision, base: document.base() };
    }, id);
    await again.close();
    await rm(profile, { recursive: true });

    const edits = Array.from({ length: recovered.revision }, (_, index) => `;${index + 1}`);
    expect(last).toBeGreaterThan(0);
    expect(recovered.revision).toBeGreaterThanOrEqual(last);
    expect(recovered).toMatchObject({
      text: `start${edits.join("")}`,
      access: "write",
      base: "start",
    });
  });
}
