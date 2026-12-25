import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { ready, test as base } from "./fixture.ts";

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

/** Answers every file dialog of the page with this file, or dismisses it, but not before `after` ends. */
async function answerDialogs(page: Page, file?: string, after: Promise<void> = Promise.resolve()) {
  const client = await page.context().newCDPSession(page);
  await client.send("Page.enable");
  await client.send("Page.setInterceptFileChooserDialog", { enabled: true, mode: "handle" });
  client.on("Page.fileChooserOpened", ({ requestId = "" }) => {
    void after.then(() =>
      client.send("Page.handleFileChooser", {
        requestId,
        ...(file === undefined ? { action: "cancel" } : { action: "accept", paths: [file] }),
      }),
    );
  });
}

/** The browser opens a dialog only after a click. */
async function saveElsewhere(page: Page) {
  await page.bringToFront();
  await page.mouse.click(10, 10);
  return page.evaluate(async () => (await shared.save("elsewhere")).outcome);
}

/** Opens the file from a dialog, which gives the page a handle to it. */
async function openOnDisk(page: Page, file: string) {
  await answerDialogs(page, file);
  await page.bringToFront();
  await page.mouse.click(10, 10);
  await page.evaluate(async () => {
    globalThis.shared = await rdlit.open(await rdlit.pick());
  });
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
    const handle = await showSaveFilePicker({ suggestedName: "new.rdl", types: [] });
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

for (const edited of [false, true]) {
  const what = edited ? "keeps its edits and shows the change" : "takes the text";
  test(`an open document whose file gets a copy ${what}`, async ({ page, file }) => {
    const other = await ready(await page.context().newPage());
    await answerDialogs(page, file);
    await openOnDisk(other, file);
    if (edited) await other.evaluate(() => shared.insert(0, "edited "));
    await openMine(page);
    expect(await saveElsewhere(page)).toBe("copied");
    expect(await readFile(file, "utf8")).toBe("my text");
    expect(await page.evaluate(() => shared.view().savesTo)).toBe("dialog");

    const owner = () =>
      other.evaluate(() => ({
        text: shared.text(),
        diskChanged: shared.view().conflict !== undefined,
      }));
    await expect
      .poll(owner)
      .toEqual(
        edited
          ? { text: "edited their text", diskChanged: true }
          : { text: "my text", diskChanged: false },
      );
    const saves = await other.evaluate(async () => {
      const { outcome, conflict } = await shared.save();
      shared.undo();
      return [outcome, shared.text(), (await shared.save(conflict)).outcome];
    });
    expect(saves).toEqual([edited ? "Conflict" : "written", "their text", "written"]);
    expect(await owner()).toEqual({ text: "their text", diskChanged: false });
  });
}

test("a failed write tells that the chosen file is empty now", async ({ page, file }) => {
  await answerDialogs(page, file);
  await openMine(page);
  await page.evaluate(() => {
    shared.insert(0, "all ");
    rdlit.gate.failFileWrite();
  });
  await page.mouse.click(10, 10);
  const { edited, ...failed } = await page.evaluate(async () => {
    const { outcome, emptied } = await shared.save();
    return { outcome, emptied, edited: shared.view().edited };
  });
  expect(failed).toEqual({ outcome: "FileError:denied", emptied: true });
  expect(edited).toBe(true);
  expect(await readFile(file, "utf8")).toBe("");
});

test("a document knows that a failed save emptied its own file", async ({ page, file }) => {
  await openOnDisk(page, file);
  await page.evaluate(() => rdlit.gate.failFileWrite());
  expect(await saveElsewhere(page)).toBe("FileError:denied");
  expect(await readFile(file, "utf8")).toBe("");
  const after = await page.evaluate(async () => {
    const { edited, savesTo } = shared.view();
    return { edited, savesTo, outcome: (await shared.save()).outcome };
  });
  expect(after).toEqual({ edited: true, savesTo: "file", outcome: "written" });
  expect(await readFile(file, "utf8")).toBe("their text");
});

test("a file chosen after the document closed is not left empty", async ({ page, file }) => {
  const closed = Promise.withResolvers<void>();
  await answerDialogs(page, file, closed.promise);
  await openMine(page);
  await page.mouse.click(10, 10);
  await page.evaluate(async () => {
    globalThis.running = [shared.save("elsewhere")];
    await new Promise((resolve) => setTimeout(resolve, 200));
    await shared.close();
  });
  closed.resolve();
  const outcome = await page.evaluate(async () => (await Promise.all(running))[0]);
  expect(outcome).toMatchObject({ outcome: "copied" });
  expect(await readFile(file, "utf8")).toBe("my text");
});
