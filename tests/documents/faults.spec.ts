import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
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

test("without storage a file opens in memory, and its edits are stored when storage is back", async ({
  page,
  context,
}) => {
  await ready(page);
  const known = await page.evaluate(async () => {
    const document = await rdlit.open(await rdlit.fileOnDisk("known.rdl", "disk"));
    document.insert(0, "older ");
    await document.close();
    return document.view().id;
  });
  const other = await ready(await context.newPage());
  await other.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const opening = indexedDB.open("rdlit", 1000);
        // Without a reference the browser may collect the request and end its transaction.
        Object.assign(globalThis, { opening });
        const keepOpen = () => {
          const [name = ""] = opening.result.objectStoreNames;
          const reading = opening.transaction?.objectStore(name).count();
          reading?.addEventListener("success", keepOpen);
        };
        opening.addEventListener("upgradeneeded", () => {
          keepOpen();
          resolve();
        });
      }),
  );
  const blocked = await page.evaluate(async (id) => {
    const sources = [
      { newFile: "new.rdl" },
      new File(["disk"], "picked.rdl"),
      await rdlit.fileOnDisk("known.rdl"),
    ];
    const byId = rdlit.openOutcome(id);
    const documents = await Promise.all(sources.map((source) => rdlit.open(source)));
    globalThis.opened = documents;
    for (const document of documents) document.insert(0, "newer ");
    return {
      byId: await byId,
      documents: documents.map((document) => [document.text(), document.view().storage]),
    };
  }, known);
  const unsaved = { state: "unsaved", reason: "blocked" };
  expect(blocked).toEqual({
    byId: "StorageError:blocked",
    documents: [
      ["newer ", unsaved],
      ["newer disk", unsaved],
      ["newer disk", unsaved],
    ],
  });

  // Closing the tab undoes the unfinished upgrade.
  await other.close();
  const stored = await page.evaluate(async (id) => {
    for (const document of opened) {
      await rdlit.until(document, ({ storage }) => storage.state === "saved");
    }
    const older = await rdlit.open(id);
    return { older: older.text(), documents: (await rdlit.recent()).length };
  }, known);
  expect(stored).toEqual({ older: "older disk", documents: 4 });
});

test("a browser that keeps no data for the site still opens, edits, and saves a file", async ({
  baseURL,
  browserName,
}, info) => {
  const profile = await mkdtemp(join(info.project.outputDir, "../refused-"));
  await mkdir(join(profile, "Default"));
  const refuse = { profile: { default_content_setting_values: { cookies: 2 } } };
  await writeFile(join(profile, "Default/Preferences"), JSON.stringify(refuse));
  const context =
    browserName === "firefox"
      ? await firefox.launchPersistentContext(profile, {
          firefoxUserPrefs: { "network.cookie.cookieBehavior": 2 },
        })
      : await chromium.launchPersistentContext(profile, { channel: "chromium" });
  const page = await context.newPage();
  await page.goto(String(baseURL));
  await page.waitForFunction(() => "rdlit" in globalThis);
  const opened = await page.evaluate(async () => {
    Reflect.deleteProperty(globalThis, "showSaveFilePicker");
    globalThis.shared = await rdlit.open(new File(["text"], "refused.rdl"));
    const edited = shared.insert(0, "NEW ");
    return { edited, text: shared.text(), view: shared.view() };
  });
  expect(opened).toMatchObject({
    edited: "ok",
    text: "NEW text",
    view: { access: "write", storage: { state: "unsaved", reason: "gone" } },
  });
  const download = page.waitForEvent("download");
  const saved = page.evaluate(async () => (await shared.save()).outcome);
  const chunks = await (await (await download).createReadStream()).toArray();
  expect(Buffer.concat(chunks).toString()).toBe("NEW text");
  expect(await saved).toBe("downloaded");
  await context.close();
  await rm(profile, { recursive: true });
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
