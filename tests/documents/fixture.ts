import { test as base, type BrowserContext, type Page } from "@playwright/test";

export async function ready(page: Page) {
  await page.goto("/");
  await page.waitForFunction(() => "rdlit" in globalThis);
  return page;
}

/** Keeps every other tab away from the storage until the returned function runs. */
export async function blockStorage(context: BrowserContext) {
  const other = await ready(await context.newPage());
  await other.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const opening = indexedDB.open("rdlit", 1000);
        // Without a reference the browser may collect the request and end its transaction.
        Object.assign(globalThis, { opening });
        const keepOpen = () => {
          const { transaction } = opening;
          const [name = ""] = transaction?.objectStoreNames ?? [];
          const reading = transaction?.objectStore(name).count();
          reading?.addEventListener("success", keepOpen);
        };
        opening.addEventListener("upgradeneeded", () => {
          if (opening.result.objectStoreNames.length === 0) {
            opening.result.createObjectStore("temporary");
          }
          keepOpen();
          resolve();
        });
      }),
  );
  // Closing the tab undoes the unfinished upgrade.
  return () => other.close();
}

export const test = base.extend({
  page: async ({ page }, use) => {
    await ready(page);
    await use(page);
  },
});
