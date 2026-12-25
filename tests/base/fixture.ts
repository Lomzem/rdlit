import { rmSync } from "node:fs";
import { test as base, type Page } from "@playwright/test";
import { scratch } from "./git.ts";

/** Answers every dialog of the page with this path, or dismisses it. */
export async function answerDialogs(page: Page, path?: string) {
  const client = await page.context().newCDPSession(page);
  await client.send("Page.enable");
  await client.send("Page.setInterceptFileChooserDialog", { enabled: true, mode: "handle" });
  client.on("Page.fileChooserOpened", ({ requestId = "" }) => {
    void client.send("Page.handleFileChooser", {
      requestId,
      ...(path === undefined ? { action: "cancel" } : { action: "accept", paths: [path] }),
    });
  });
  return () => client.detach();
}

/** The browser opens a dialog only after a click. */
export async function click(page: Page) {
  await page.bringToFront();
  await page.mouse.click(10, 10);
}

/** Gives the page a folder, through the real dialog. */
export async function pickFolder(page: Page, folder: string) {
  const stop = await answerDialogs(page, folder);
  await click(page);
  await page.evaluate(async () => {
    const start = await navigator.storage.getDirectory();
    globalThis.folder = await showDirectoryPicker({ mode: "read", startIn: start });
  });
  await stop();
}

export async function load(page: Page, url = "/") {
  await page.goto(url);
  await page.waitForFunction(() => "repositories" in globalThis, undefined, { timeout: 10_000 });
}

/** Chooses the folder as the user does, and keeps the repository of the file for the test. */
export async function choose(page: Page, folder: string, file: string) {
  const stop = await answerDialogs(page, folder);
  await click(page);
  const reason = await page.evaluate(async (path) => {
    const repository = await repositories.choose(
      await repositories.fileAt(globalThis.folder, path),
    );
    if (typeof repository !== "object") return repository;
    globalThis.repository = repository;
    return undefined;
  }, file);
  await stop();
  return reason;
}

export const test = base.extend<{ disk: string }>({
  /** A new directory on the real disk, which the page may read. */
  disk: async ({ page }, use) => {
    const disk = scratch("base");
    await load(page);
    await pickFolder(page, disk);
    await use(disk);
    rmSync(disk, { recursive: true });
  },
});
