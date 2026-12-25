import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test as base, type Page } from "@playwright/test";
import { chip, fileIn, start } from "../chip.ts";

export const TEXT = chip(3);

/** A real directory, because only real files have dialogs and permissions. */
export const test = base.extend<{ disk: string }>({
  disk: async ({ browserName }, use) => {
    base.skip(browserName !== "chromium", "Only Chromium has file handles.");
    // Chromium refuses the files in some hidden directories of the user.
    const directory = await mkdtemp(join(tmpdir(), "rdlit-app-"));
    await use(directory);
    await rm(directory, { recursive: true });
  },
});

/** Answers the file dialogs of the page: with the file from `choose`, or dismisses them. */
export async function answerDialogs(page: Page) {
  const client = await page.context().newCDPSession(page);
  let file: string | undefined;
  await client.send("Page.enable");
  await client.send("Page.setInterceptFileChooserDialog", { enabled: true, mode: "handle" });
  client.on("Page.fileChooserOpened", ({ requestId = "" }) => {
    void client.send("Page.handleFileChooser", {
      requestId,
      ...(file === undefined ? { action: "cancel" } : { action: "accept", paths: [file] }),
    });
  });
  return {
    choose: (path: string | undefined) => {
      file = path;
    },
  };
}

/** Opens a file that the user let the page write before, because nobody can answer that question. */
export async function openMore(
  page: Page,
  dialogs: Awaited<ReturnType<typeof answerDialogs>>,
  path: string,
  text = TEXT,
) {
  dialogs.choose(path);
  await page.mouse.click(700, 500);
  await page.evaluate(() => showSaveFilePicker({ suggestedName: "", types: [] }));
  await writeFile(path, text);
  if ((await fileIn(page).count()) > 0) {
    await fileIn(page).click();
    await page.getByRole("menuitem", { name: "Open…" }).click();
  } else await page.getByRole("button", { name: "Open…" }).click();
  await page.locator("[data-node]").first().waitFor();
}

export async function openOnDisk(page: Page, path: string, text = TEXT) {
  await start(page);
  const dialogs = await answerDialogs(page);
  await openMore(page, dialogs, path, text);
  return dialogs;
}

/** The user comes back to the page. */
export function look(page: Page) {
  return page.evaluate(() => dispatchEvent(new Event("focus")));
}
