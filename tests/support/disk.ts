import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test as base, type Page } from "@playwright/test";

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
