import type { Page } from "@playwright/test";
import { answerDialogs, pickFolder } from "../base/fixture.ts";

/** Drops a file of a folder on the page, with the handle that a browser gives for it. */
export async function dropFrom(page: Page, folder: string, name: string) {
  await pickFolder(page, folder);
  await page.evaluate(async (file) => {
    const handle = await globalThis.folder.getFileHandle(file);
    const item = {
      kind: "file",
      getAsFile: () => null,
      getAsFileSystemHandle: () => Promise.resolve(handle),
    };
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: { items: [item] } });
    dispatchEvent(event);
  }, name);
}

/** Compares with the last commit of the folder, which the browser asks for. */
export async function chooseHead(page: Page, folder: string) {
  const stop = await answerDialogs(page, folder);
  await page.getByRole("button", { name: "HEAD Folder…" }).click();
  await page.getByRole("button", { name: "Compare with" }).filter({ hasText: "HEAD" }).waitFor();
  await stop();
}
