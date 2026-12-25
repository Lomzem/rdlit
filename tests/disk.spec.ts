import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { chip, editor, expectNoStrip, expectStrip, fileIn, openRecent, start } from "./chip.ts";
import { answerDialogs, test } from "./support/disk.ts";

const TEXT = chip(3);

/** Opens a file that the user let the page write before, because nobody can answer that question. */
async function openOnDisk(page: Page, path: string) {
  await start(page);
  const dialogs = await answerDialogs(page);
  dialogs.choose(path);
  await page.mouse.click(700, 500);
  await page.evaluate(() => showSaveFilePicker({ suggestedName: "", types: [] }));
  await writeFile(path, TEXT);
  await page.getByRole("button", { name: "Open…" }).click();
  await page.locator("[data-node]").first().waitFor();
  return dialogs;
}

async function type(page: Page, text: string) {
  await page.keyboard.press("Control+e");
  await expect(editor(page)).toBeFocused();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type(text);
}

/** The user comes back to the page. */
function look(page: Page) {
  return page.evaluate(() => dispatchEvent(new Event("focus")));
}

test("Ctrl+S writes the file, and Save as goes on with the chosen one", async ({ page, disk }) => {
  const path = join(disk, "chip.rdl");
  const dialogs = await openOnDisk(page, path);
  await type(page, "// one\n");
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
  await type(page, "// mine\n");
  await rename(join(disk, "sub"), join(disk, "away"));
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expectStrip(page, "Save refused · File not found", ["Retry", "Save copy"]);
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
  await type(page, "// mine\n");
  await page.evaluate(() => {
    FileSystemHandle.prototype.requestPermission = () => Promise.resolve("denied");
  });
  await page.keyboard.press("Control+s");
  await expectStrip(page, "Save refused · Browser permission", ["Retry", "Save copy"]);
  expect(await readFile(path, "utf8")).toBe(TEXT);
});

test("a slow save shows that it still runs", async ({ page, disk }) => {
  const path = join(disk, "chip.rdl");
  await openOnDisk(page, path);
  await type(page, "// mine\n");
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
  await type(page, "// mine\n");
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
  await type(page, "// mine\n");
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
  await type(page, "// mine\n");
  await writeFile(path, `// theirs\n${TEXT}`);
  await look(page);
  dialogs.choose(join(disk, "copy.rdl"));
  await page.getByRole("button", { name: "Save copy" }).click();
  await expect.poll(() => readFile(join(disk, "copy.rdl"), "utf8")).toBe(`// mine\n${TEXT}`);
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
