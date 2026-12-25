import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { test as base } from "./fixture.ts";

/** A real file, because the private file system has no dialog and no permissions. */
const test = base.extend<{ file: string }>({
  file: async ({ browserName }, use) => {
    base.skip(browserName !== "chromium", "Only Chromium has these dialogs.");
    // Chromium refuses the files in some hidden directories of the user.
    const directory = await mkdtemp(join(tmpdir(), "rdlit-dialog-"));
    const file = join(directory, "disk.rdl");
    await writeFile(file, "their text");
    await use(file);
    await rm(directory, { recursive: true });
  },
});

/** Answers every file dialog of the page with this file, or dismisses it. */
async function answerDialogs(page: Page, file?: string) {
  const client = await page.context().newCDPSession(page);
  await client.send("Page.enable");
  await client.send("Page.setInterceptFileChooserDialog", { enabled: true, mode: "handle" });
  client.on("Page.fileChooserOpened", ({ requestId = "" }) => {
    void client.send("Page.handleFileChooser", {
      requestId,
      ...(file === undefined ? { action: "cancel" } : { action: "accept", paths: [file] }),
    });
  });
}

/** The browser opens a dialog only after a click. */
async function saveElsewhere(page: Page) {
  await page.bringToFront();
  await page.mouse.click(10, 10);
  return page.evaluate(async () => (await shared.save("elsewhere")).outcome);
}

function openMine(page: Page) {
  return page.evaluate(async () => {
    globalThis.shared = await rdlit.open(new File(["my text"], "mine.rdl"));
  });
}

test("the save dialog empties the file before the page can read it", async ({ page, file }) => {
  await answerDialogs(page, file);
  await page.mouse.click(10, 10);
  const size = await page.evaluate(async () => {
    const handle = await showSaveFilePicker({ suggestedName: "new.rdl" });
    return (await handle.getFile()).size;
  });
  expect(size).toBe(0);
  expect(await readFile(file, "utf8")).toBe("");
});

test("a chosen file gets the text and belongs to the document", async ({ page, file }) => {
  await answerDialogs(page, file);
  await openMine(page);
  expect(await saveElsewhere(page)).toBe("written");
  expect(await readFile(file, "utf8")).toBe("my text");
  const saved = await page.evaluate(async () => {
    shared.insert(0, "all ");
    const { outcome } = await shared.save();
    return { outcome, name: shared.view().name };
  });
  expect(saved).toEqual({ outcome: "written", name: "disk.rdl" });
  expect(await readFile(file, "utf8")).toBe("all my text");
});

test("a dismissed dialog changes nothing", async ({ page, file }) => {
  await answerDialogs(page);
  await openMine(page);
  expect(await saveElsewhere(page)).toBe("Cancelled");
  expect(await page.evaluate(() => shared.view().savesTo)).toBe("dialog");
  expect(await readFile(file, "utf8")).toBe("their text");
});
