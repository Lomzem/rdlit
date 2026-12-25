import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, expect, firefox, type Page } from "@playwright/test";
import type { DocumentId } from "#features/documents";
import { blockStorage, ready, test } from "./fixture.ts";

/**
 * SIGKILL to the browser and to every process that it started. The scan is one command, because a
 * busy test runner can take seconds for a scan of its own.
 */
function killBrowserOf(profile: string) {
  spawnSync("pkill", ["-KILL", "-f", "--", profile]);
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
  const release = await blockStorage(context);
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

  await release();
  const stored = await page.evaluate(async (id) => {
    for (const document of opened) {
      await rdlit.until(document, ({ storage }) => storage.state === "saved");
    }
    const older = await rdlit.open(id);
    return { older: older.text(), documents: (await rdlit.recent()).length };
  }, known);
  expect(stored).toEqual({ older: "older disk", documents: 4 });
});

test("a tab that reads shows that the storage is gone, and can store the document again", async ({
  page,
  context,
}) => {
  const reader = await ready(await context.newPage());
  const id = await page.evaluate(async () => {
    globalThis.shared = await rdlit.open(new File(["text"], "gone.rdl"));
    shared.insert(0, "kept ");
    await shared.flush();
    return shared.view().id;
  });
  await reader.evaluate(async (known) => {
    globalThis.shared = await rdlit.open(known);
  }, id);
  await page.evaluate(async () => {
    await shared.close();
    indexedDB.deleteDatabase("rdlit");
  });
  await expect
    .poll(() => reader.evaluate(() => shared.view().storage))
    .toEqual({ state: "stale", reason: "gone" });
  const again = await reader.evaluate(async () => {
    const taken = await shared.takeOver();
    return { taken, flushed: await shared.flush(), storage: shared.view().storage };
  });
  expect(again).toEqual({ taken: "ok", flushed: "ok", storage: { state: "saved" } });
  await reader.evaluate(() => shared.close());
  expect(await page.evaluate(async (known) => (await rdlit.open(known)).text(), id)).toBe(
    "kept text",
  );
});

for (const store of ["pages", "steps", "journal", "snapshots"]) {
  test(`a document that lost a part of its ${store} does not open with a shorter text`, async ({
    page,
  }) => {
    const result = await page.evaluate(async (from) => {
      const whole = await rdlit.open(new File(["whole"], "whole.rdl"));
      const document = await rdlit.open(new File(["page ".repeat(60_000)], "damaged.rdl"));
      for (let edit = 0; edit < 600; edit += 1) document.insert(0, "x");
      await document.flush();
      document.insert(0, "y");
      await document.flush();
      document.insert(0, "z");
      await document.close();
      const { id } = document.view();
      await rdlit.gate.deleteRow(from, id);
      return {
        opened: await rdlit.openOutcome(id),
        known: (await rdlit.recent()).length,
        other: await rdlit.openOutcome(whole.view().id),
      };
    }, store);
    expect(result).toEqual({ opened: "StorageError:damaged", known: 2, other: "ok" });
  });
}

for (const done of [-1, 99_999, NaN]) {
  test(`a document with ${done} steps to undo is damaged, but its file opens`, async ({ page }) => {
    const result = await page.evaluate(async (wrong) => {
      const file = await rdlit.fileOnDisk("steps.rdl", "text");
      const document = await rdlit.open(file);
      document.insert(0, "my ");
      await document.close();
      const { id } = document.view();
      const again = await rdlit.open(id);
      await again.close();
      await rdlit.gate.damageSnapshot(id, wrong);
      const start = performance.now();
      const fresh = await rdlit.open(file);
      const took = performance.now() - start;
      const { savesTo } = fresh.view();
      return {
        opened: await rdlit.openOutcome(id),
        text: fresh.text(),
        savesTo,
        isFast: took < 2000,
      };
    }, done);
    expect(result).toEqual({
      opened: "StorageError:damaged",
      text: "text",
      savesTo: "file",
      isFast: true,
    });
  });
}

test("a damaged file row hides no other document", async ({ page }) => {
  const names = await page.evaluate(async () => {
    const damaged = await rdlit.open(new File(["one"], "one.rdl"));
    const whole = await rdlit.open(new File(["two"], "two.rdl"));
    await Promise.all([damaged.close(), whole.close()]);
    await rdlit.gate.damageFileRow(damaged.view().id);
    const again = await rdlit.open(new File(["two"], "two.rdl"));
    return { isSame: again.view().id === whole.view().id, recent: await rdlit.recent() };
  });
  expect(names).toMatchObject({ isSame: true, recent: [{ name: "two.rdl" }] });
});

test("a quota that ends after a good store keeps the edits until there is room", async ({
  page,
}) => {
  const refused = await page.evaluate(async () => {
    globalThis.shared = await rdlit.open(new File(["text"], "later.rdl"));
    shared.insert(0, "1 ");
    await shared.flush();
    rdlit.gate.refuseTransactions(true);
    shared.insert(0, "2 ");
    const flushed = await shared.flush();
    shared.insert(0, "3 ");
    const { storage, storedRevision, revision } = shared.view();
    return { flushed, storage, storedRevision, revision };
  });
  expect(refused).toEqual({
    flushed: "StorageError:quota",
    storage: { state: "unsaved", reason: "quota" },
    storedRevision: 1,
    revision: 3,
  });
  const id = await page.evaluate(async () => {
    rdlit.gate.refuseTransactions(false);
    await rdlit.until(shared, ({ storage }) => storage.state === "saved");
    return shared.view().id;
  });
  await ready(page);
  const reopened = await page.evaluate(async (known) => (await rdlit.open(known)).text(), id);
  expect(reopened).toBe("3 2 1 text");
});

test("every write transaction waits for the disk", async ({ page }) => {
  const kinds = await page.evaluate(async () => {
    const seen = rdlit.gate.recordDurability();
    const document = await rdlit.open(new File(["text"], "strict.rdl"));
    document.insert(0, "a ");
    await document.close();
    return [...seen];
  });
  expect(kinds).toEqual(["strict"]);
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
    await expect.poll(() => last).toBeGreaterThan(0);
    await page.waitForTimeout(delay);
    killBrowserOf(profile);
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
    expect(recovered.revision).toBeGreaterThanOrEqual(last);
    expect(recovered).toMatchObject({
      text: `start${edits.join("")}`,
      access: "write",
      base: "start",
    });
  });
}
