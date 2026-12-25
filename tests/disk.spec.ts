import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import {
  chip,
  dropFile,
  editor,
  expectNoStrip,
  expectStrip,
  expectAboveStrips,
  expectStrips,
  fileIn,
  openRecent,
  registerIn,
  showRecent,
  strip,
  typeFirst,
  untilStored,
} from "./chip.ts";
import { answerDialogs, look, openOnDisk, test, TEXT } from "./support/disk.ts";

test("Ctrl+S writes the file, and Save as goes on with the chosen one", async ({ page, disk }) => {
  const path = join(disk, "chip.rdl");
  const dialogs = await openOnDisk(page, path);
  await typeFirst(page, "// one\n");
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl, unsaved");
  await page.keyboard.press("Control+s");
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
  expect(await readFile(path, "utf8")).toBe(`// one\n${TEXT}`);

  await page.keyboard.type("// two\n");
  dialogs.choose(undefined);
  const saveAs = async () => {
    await fileIn(page).click();
    await page.getByRole("menuitem", { name: "Save as…" }).click();
  };
  await saveAs();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl, unsaved");
  dialogs.choose(join(disk, "other.rdl"));
  await saveAs();
  await expect(fileIn(page)).toHaveAccessibleName("other.rdl");
  expect(await readFile(join(disk, "other.rdl"), "utf8")).toBe(`// one\n// two\n${TEXT}`);
  expect(await readFile(path, "utf8")).toBe(`// one\n${TEXT}`);
});

test("a refused save keeps the edits, and Retry saves them", async ({ page, disk }) => {
  const path = join(disk, "sub", "chip.rdl");
  await mkdir(join(disk, "sub"));
  await openOnDisk(page, path);
  await typeFirst(page, "// mine\n");
  await rename(join(disk, "sub"), join(disk, "away"));
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expectStrip(page, "Save refused · File not found", ["Retry", "Save copy", "×"]);
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl, unsaved");
  await rename(join(disk, "away"), join(disk, "sub"));
  await page.getByRole("button", { name: "Retry" }).click();
  await expectNoStrip(page);
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
  expect(await readFile(path, "utf8")).toBe(`// mine\n${TEXT}`);
});

test("without the permission of the user, the file stays as it is", async ({ page, disk }) => {
  const path = join(disk, "chip.rdl");
  await openOnDisk(page, path);
  await typeFirst(page, "// mine\n");
  await page.evaluate(() => {
    FileSystemHandle.prototype.requestPermission = () => Promise.resolve("denied");
  });
  await page.keyboard.press("Control+s");
  await expectStrip(page, "Save refused · Browser permission", ["Retry", "Save copy", "×"]);
  expect(await readFile(path, "utf8")).toBe(TEXT);
});

test("a slow save shows that it still runs", async ({ page, disk }) => {
  const path = join(disk, "chip.rdl");
  await openOnDisk(page, path);
  await typeFirst(page, "// mine\n");
  await page.evaluate(() => {
    const create = Reflect.get(FileSystemFileHandle.prototype, "createWritable");
    const answered = new Promise((resolve) => Object.assign(globalThis, { answer: resolve }));
    FileSystemFileHandle.prototype.createWritable = async function createLate() {
      await answered;
      return create.call(this);
    };
  });
  await page.keyboard.press("Control+s");
  await expectStrip(page, "◷ Saving chip.rdl…", []);
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl, unsaved");
  await page.evaluate("answer()");
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
  await expectNoStrip(page);
});

test("the version on disk replaces the text, and Undo brings the text back", async ({
  page,
  disk,
}) => {
  const path = join(disk, "chip.rdl");
  await openOnDisk(page, path);
  await typeFirst(page, "// mine\n");
  await writeFile(path, `// theirs\n${TEXT}`);
  await look(page);
  await expectStrip(page, /Changed on disk\s+\d\d:\d\d/u, ["Compare", "Reload", "Save copy"]);
  await page.getByRole("button", { name: "Reload" }).click();
  await expectNoStrip(page);
  await expect(editor(page)).toContainText("// theirs");
  await expect(editor(page)).not.toContainText("// mine");
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(editor(page)).toContainText("// mine");
  await page.keyboard.press("Control+s");
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
  expect(await readFile(path, "utf8")).toBe(`// mine\n${TEXT}`);
});

test("the user takes parts of the version on disk", async ({ page, disk }) => {
  const path = join(disk, "chip.rdl");
  await openOnDisk(page, path);
  await typeFirst(page, "// mine\n");
  const theirs = TEXT.replace("ctrl_value[31:16] = 0x0", "ctrl_value[31:16] = 0x9");
  await writeFile(path, theirs.replace("0x20210008", "0x20210040"));
  await page.keyboard.press("Control+s");
  await expectStrip(page, /Changed on disk/u, ["Compare", "Reload", "Save copy"]);
  await page.keyboard.press("Control+s");
  const panel = page.getByRole("region", { name: "Compare chip.rdl" });
  const reset = panel.getByRole("group", { name: "dma0_ctrl_value Reset" });
  await expect(reset.getByRole("button", { name: "Current 0x0" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await reset.getByRole("button", { name: "Disk 0x9" }).click();
  await expect(
    panel.getByRole("group", { name: "DMA0_MASK Address" }).getByRole("button"),
  ).toHaveText(["Current 0x20210008", "Disk 0x20210040"]);
  await expect(panel.getByRole("group")).toHaveCount(3);
  await panel.getByRole("button", { name: "Apply" }).click();
  await expect(panel).toHaveCount(0);
  await expectNoStrip(page);
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl, unsaved");
  await page.keyboard.press("Control+s");
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
  const saved = `// mine\n${TEXT.replace("ctrl_value[31:16] = 0x0", "ctrl_value[31:16] = 0x9")}`;
  expect(await readFile(path, "utf8")).toBe(saved);
});

test("a copy leaves the conflict and the edits, and a new version starts Compare again", async ({
  page,
  disk,
}) => {
  const path = join(disk, "chip.rdl");
  const dialogs = await openOnDisk(page, path);
  await typeFirst(page, "// mine\n");
  await writeFile(path, `// theirs\n${TEXT}`);
  await look(page);
  dialogs.choose(join(disk, "copy.rdl"));
  await page.getByRole("button", { name: "Save copy" }).click();
  const readCopy = () => readFile(join(disk, "copy.rdl"), "utf8").catch(() => "");
  await expect.poll(readCopy).toBe(`// mine\n${TEXT}`);
  await expectStrip(page, /Changed on disk/u, ["Compare", "Reload", "Save copy"]);
  await page.getByRole("button", { name: "Compare" }).click();
  await expect(page.getByRole("button", { name: "Current mine" })).toBeFocused();
  await page.getByRole("button", { name: "Disk theirs" }).click();
  await writeFile(path, `// newer\n${TEXT}`);
  await look(page);
  await expect(page.getByRole("button", { name: "Disk newer" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await page.keyboard.press("Escape");
  await expectStrip(page, /Changed on disk/u, ["Compare", "Reload", "Save copy"]);
});

test("a file without edits follows the disk, and a reload keeps its handle", async ({
  page,
  disk,
}) => {
  const path = join(disk, "chip.rdl");
  await openOnDisk(page, path);
  await page.reload();
  await page.locator("[data-node]").first().waitFor();
  await writeFile(path, chip(4));
  await look(page);
  await expect(page.getByRole("button", { name: /^DMA0_CLEAR,/u })).toBeVisible();
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
  await expectNoStrip(page);
});

test("a reading tab saves a copy but not the file", async ({ page: writer, context, disk }) => {
  const path = join(disk, "chip.rdl");
  await openOnDisk(writer, path);
  const page = await context.newPage();
  await openRecent(page);
  const dialogs = await answerDialogs(page);
  dialogs.choose(join(disk, "copy.rdl"));
  await page.keyboard.press("Control+s");
  await expect(page.locator(".strip .flash")).toHaveCount(1);
  await page.getByRole("button", { name: "Save copy" }).click();
  await expect.poll(() => readFile(join(disk, "copy.rdl"), "utf8").catch(() => "")).toBe(TEXT);
  await rm(path);
});

/** As after all tabs of the page closed. Then nobody could answer the real question. */
async function askAgain(page: Page, answers: readonly PermissionState[]) {
  await page.addInitScript((given) => {
    const left = [...given];
    let state: PermissionState = "prompt";
    FileSystemHandle.prototype.queryPermission = () => Promise.resolve(state);
    FileSystemHandle.prototype.requestPermission = () => {
      state = left.shift() ?? "granted";
      return Promise.resolve(state);
    };
  }, answers);
}

test("a file from the list asks for the file, and says when it could not read it", async ({
  page: before,
  context,
  disk,
}) => {
  const path = join(disk, "chip.rdl");
  await openOnDisk(before, path);
  await showRecent(before);
  await writeFile(path, chip(4));
  const page = await context.newPage();
  await askAgain(page, ["denied"]);
  await openRecent(page);
  const fourth = page.getByRole("button", { name: /^DMA0_CLEAR,/u });
  await expectStrip(page, "File not read · Browser permission", ["Read file"]);
  await expect(fourth).toHaveCount(0);
  await page.getByRole("button", { name: "Read file" }).click();
  await expect(fourth).toBeVisible();
  await expectNoStrip(page);

  await page.reload();
  await expectStrip(page, "File not read · Browser permission", ["Read file"]);
});

test("a file from the list opens with the text of the disk", async ({
  page: before,
  context,
  disk,
}) => {
  const path = join(disk, "chip.rdl");
  await openOnDisk(before, path);
  await showRecent(before);
  await writeFile(path, chip(4));
  const page = await context.newPage();
  await askAgain(page, []);
  await openRecent(page);
  await expect(page.getByRole("button", { name: /^DMA0_CLEAR,/u })).toBeVisible();
  await expectNoStrip(page);
});

test("a file that is gone counts as unsaved, and Save as goes on with another", async ({
  page,
  disk,
}) => {
  const path = join(disk, "chip.rdl");
  const dialogs = await openOnDisk(page, path);
  await rm(path);
  await look(page);
  await expectStrip(page, "File not found", ["Save as…"]);
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl, unsaved");
  await showRecent(page);
  await page.getByRole("button", { name: "Remove chip.rdl" }).click();
  await expectStrip(page, "chip.rdl · Unsaved edits", ["Discard", "Cancel"]);
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: /^chip\.rdl, unsaved/u }).click();
  dialogs.choose(join(disk, "next.rdl"));
  await page.getByRole("button", { name: "Save as…" }).click();
  await expect(fileIn(page)).toHaveAccessibleName("next.rdl");
  await expectNoStrip(page);
  expect(await readFile(join(disk, "next.rdl"), "utf8")).toBe(TEXT);
});

test("a save to a file that is gone gives one reason", async ({ page, disk }) => {
  const path = join(disk, "chip.rdl");
  await openOnDisk(page, path);
  await rm(path);
  await look(page);
  await expectStrip(page, "File not found", ["Save as…"]);
  await page.keyboard.press("Control+s");
  await expect(page.locator(".strip .flash")).toBeVisible();
  await expectStrip(page, "File not found", ["Save as…"]);
  await expect(page.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
});

test("a refused save goes away when another tab takes over", async ({
  page: first,
  context,
  disk,
}) => {
  const path = join(disk, "sub", "chip.rdl");
  await mkdir(join(disk, "sub"));
  await openOnDisk(first, path);
  await typeFirst(first, "// mine\n");
  await rename(join(disk, "sub"), join(disk, "away"));
  await first.keyboard.press("Control+s");
  await expectStrip(first, "Save refused · File not found", ["Retry", "Save copy", "×"]);
  const page = await context.newPage();
  await openRecent(page);
  await page.getByRole("button", { name: "Take over" }).click();
  await expect(page.getByRole("button", { name: "Take over" })).toHaveCount(0);
  await expectStrip(first, "Read only · Open in another tab", ["Take over", "Save copy"]);
});

test("an answer hides nothing that the user has to know about the file", async ({ page, disk }) => {
  const path = join(disk, "chip.rdl");
  await openOnDisk(page, path);
  await typeFirst(page, "// mine\n");
  await dropFile(page, Buffer.from([0xff, 0xfe, 0x00]), "photo.png");
  await expectStrips(page, ["photo.png · Not UTF-8"]);
  await writeFile(path, `// theirs\n${TEXT}`);
  await look(page);
  await expectStrips(page, [/Changed on disk/u, "photo.png · Not UTF-8"]);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expectStrips(page, [/Changed on disk/u]);
  await page.getByRole("button", { name: "Reload" }).click();
  await expectNoStrip(page);

  await chmod(path, 0o444);
  await page.evaluate(() => {
    const begin = Reflect.get(IDBDatabase.prototype, "transaction");
    IDBDatabase.prototype.transaction = function refusing(...given) {
      const transaction = begin.apply(this, given);
      if (given[1] === "readwrite") queueMicrotask(() => transaction.abort());
      return transaction;
    };
  });
  await typeFirst(page, "// more\n");
  await page.keyboard.press("Control+s");
  await expectStrips(page, [/Browser storage/u, "Save refused · File is read-only"]);
});

test("the text reaches the file late, and then nothing says that it is not saved", async ({
  page,
  disk,
}) => {
  const path = join(disk, "chip.rdl");
  await page.clock.install();
  await openOnDisk(page, path);
  await typeFirst(page, "// mine\n");
  await page.evaluate(() => {
    const close = Reflect.get(FileSystemWritableFileStream.prototype, "close");
    const answered = new Promise((resolve) => Object.assign(globalThis, { answer: resolve }));
    FileSystemWritableFileStream.prototype.close = async function closeLate() {
      await answered;
      return close.call(this);
    };
    FileSystemWritableFileStream.prototype.abort = () => Promise.resolve();
  });
  await page.keyboard.press("Control+s");
  const status = page.locator(".strip").getByRole("status");
  await expect(async () => {
    await page.clock.fastForward(5000);
    await expect(status).toHaveText("Not saved · Disk does not answer", { timeout: 100 });
  }).toPass();
  await page.evaluate("answer()");
  await expect(async () => {
    await page.clock.runFor(500);
    await expect(fileIn(page)).toHaveAccessibleName("chip.rdl", { timeout: 100 });
  }).toPass();
  await expectNoStrip(page);
  expect(await readFile(path, "utf8")).toBe(`// mine\n${TEXT}`);
});

test("a file that this tab still saves opens again after that", async ({ page, disk }) => {
  const path = join(disk, "chip.rdl");
  await openOnDisk(page, path);
  await typeFirst(page, "// mine\n");
  await untilStored(page);
  await page.evaluate(() => {
    const create = Reflect.get(FileSystemFileHandle.prototype, "createWritable");
    const answered = new Promise((resolve) => Object.assign(globalThis, { answer: resolve }));
    FileSystemFileHandle.prototype.createWritable = async function createLate() {
      await answered;
      return create.call(this);
    };
  });
  await page.keyboard.press("Control+s");
  await showRecent(page);
  const file = page.getByRole("button", { name: /^chip\.rdl/u });
  await expect(file).toHaveAccessibleName(/unsaved/u);
  await file.click();
  await expectStrip(page, "◷ Saving chip.rdl…", []);
  await page.evaluate("answer()");
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
  await expectNoStrip(page);
  expect(await readFile(path, "utf8")).toBe(`// mine\n${TEXT}`);
});

test("the list hears that a save ended after the user left the file", async ({ page, disk }) => {
  const path = join(disk, "chip.rdl");
  await openOnDisk(page, path);
  await typeFirst(page, "// mine\n");
  await untilStored(page);
  await page.evaluate(() => {
    const create = Reflect.get(FileSystemFileHandle.prototype, "createWritable");
    FileSystemFileHandle.prototype.createWritable = async function createLate() {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      return create.call(this);
    };
  });
  await page.keyboard.press("Control+s");
  await showRecent(page);
  const file = page.getByRole("button", { name: /^chip\.rdl/u });
  await expect(file).toHaveAccessibleName(/unsaved/u);
  await expect(file).not.toHaveAccessibleName(/unsaved/u);
});

test("a save writes all of a file with several parts", async ({ page, disk }) => {
  const path = join(disk, "chip.rdl");
  const text = chip(3000);
  await openOnDisk(page, path, text);
  await typeFirst(page, "// mine\n");
  await page.keyboard.press("Control+s");
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
  expect(await readFile(path, "utf8")).toBe(`// mine\n${text}`);
});

test("a save to the file of another tab leaves a copy there", async ({ page, context, disk }) => {
  const taken = join(disk, "taken.rdl");
  const other = await context.newPage();
  await openOnDisk(other, taken);
  const dialogs = await openOnDisk(page, join(disk, "chip.rdl"));
  await typeFirst(page, "// mine\n");
  dialogs.choose(taken);
  await fileIn(page).click();
  await page.getByRole("menuitem", { name: "Save as…" }).click();
  await expectStrip(page, "Copy saved · Open in another tab", ["×"]);
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl, unsaved");
  expect(await readFile(taken, "utf8")).toBe(`// mine\n${TEXT}`);
});

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  test(`two strips cover neither the source nor the map at ${width}×${height}`, async ({
    page,
    disk,
  }) => {
    await page.setViewportSize({ width, height });
    const path = join(disk, "chip.rdl");
    await openOnDisk(page, path, chip(30));
    await typeFirst(page, "// mine\n");
    await writeFile(path, `// theirs\n${chip(30)}`);
    await look(page);
    const source = page.getByRole("region", { name: "Source" });
    await expectStrips(page, [/Changed on disk/u]);
    await expectAboveStrips(page, source);
    await dropFile(page, Buffer.from([0xff, 0xfe, 0x00]), "photo.png");
    await expectStrips(page, [/Changed on disk/u, "photo.png · Not UTF-8"]);
    await expectAboveStrips(page, source);
    await page.getByRole("button", { name: "Close source" }).click();
    const last = page.getByRole("button", { name: /^DMA3_TIMER,/u });
    await page.locator("main").press("End");
    await expect(last).toBeFocused();
    await expectAboveStrips(page, last);
  });
}

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const) {
  test(`a command of the map stands on one strip at ${width}×${height}`, async ({ page, disk }) => {
    await page.setViewportSize({ width, height });
    const path = join(disk, "chip.rdl");
    await openOnDisk(page, path, chip(40));
    await typeFirst(page, "// mine\n");
    await page.keyboard.press("Control+e");
    await writeFile(path, `// theirs\n${chip(40)}`);
    await look(page);
    await expectStrips(page, [/Changed on disk/u]);
    const last = registerIn(page, "DMA4_LIMIT");
    await page.locator("main").press("End");
    await expect(last).toBeFocused();
    await page.keyboard.press("Delete");
    await expect(strip(page)).toContainText("Delete 1 register");
    await expectStrips(page, [/Changed on disk/u]);
    await expectAboveStrips(page, strip(page));
    await expect(async () => {
      const [box, over] = [await last.boundingBox(), await strip(page).boundingBox()];
      expect((box?.y ?? Infinity) + (box?.height ?? 0)).toBeLessThanOrEqual(over?.y ?? 0);
    }).toPass({ timeout: 3000 });
    await dropFile(page, Buffer.from([0xff, 0xfe, 0x00]), "photo.png");
    await expectStrips(page, ["photo.png · Not UTF-8"]);
    await expectAboveStrips(page, strip(page));
    await page.keyboard.press("Escape");
    await expectStrips(page, [/Changed on disk/u, "photo.png · Not UTF-8"]);
  });
}

test("a file that is not read hides no syntax error and its repair", async ({
  page: before,
  context,
  disk,
}) => {
  const path = join(disk, "chip.rdl");
  await openOnDisk(before, path);
  await showRecent(before);
  await before.close();
  const page = await context.newPage();
  await askAgain(page, ["denied", "granted"]);
  await openRecent(page);
  const stale = "File not read · Browser permission";
  await expectStrip(page, stale, ["Read file"]);
  await page.keyboard.press("Control+e");
  await editor(page).getByText("mode[3:1] = 0x2;").first().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Backspace");
  await expectStrips(page, [stale, /DMA0_CTRL/u]);
  await expectAboveStrips(page, page.getByRole("region", { name: "Source" }));
  await page.getByRole("button", { name: "Insert ;" }).click();
  await expectStrips(page, [stale]);
  await expect(page.getByRole("button", { name: "Read file" })).toBeVisible();
});

test("a chosen file that is empty now stays in the strip while the user goes on", async ({
  page,
  disk,
}) => {
  const path = join(disk, "chip.rdl");
  const dialogs = await openOnDisk(page, path);
  const other = join(disk, "other.rdl");
  await writeFile(other, "// other\n");
  dialogs.choose(other);
  await typeFirst(page, " ");
  await page.evaluate(() => {
    FileSystemFileHandle.prototype.createWritable = () =>
      Promise.reject(new DOMException("Refused by the test", "NotAllowedError"));
  });
  await fileIn(page).click();
  await page.getByRole("menuitem", { name: "Save as…" }).click();
  const isEmpty = "File is empty now · Browser permission";
  await expectStrip(page, isEmpty, ["Retry", "Save copy", "×"]);
  expect(await readFile(other, "utf8")).toBe("");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
  await expectStrip(page, isEmpty, ["Retry", "Save copy", "×"]);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expectNoStrip(page);
});
