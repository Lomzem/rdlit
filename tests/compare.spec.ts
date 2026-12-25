import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import {
  chip,
  dropFile,
  editor,
  expectNoStrip,
  fileIn,
  open,
  registerIn,
  showRecent,
  strip,
  typeFirst,
} from "./chip.ts";
import { look, openOnDisk, test, TEXT } from "./support/disk.ts";

function panelIn(page: Page) {
  return page.getByRole("region", { name: "Compare chip.rdl" });
}

/** The user has an edit, and another program wrote this text. */
async function compareWith(page: Page, path: string, before: string, theirs: string) {
  await openOnDisk(page, path, before);
  await typeFirst(page, "// mine\n");
  await writeFile(path, theirs);
  await look(page);
  await page.getByRole("button", { name: "Compare" }).click();
  await expect(panelIn(page).getByRole("group").first()).toBeVisible();
}

for (const [width, height] of [
  [1440, 900],
  [1440, 420],
  [390, 700],
] as const) {
  test(`the panel shows whole choices of a small file at ${width}×${height}`, async ({
    page,
    disk,
  }) => {
    await page.setViewportSize({ width, height });
    await compareWith(page, join(disk, "chip.rdl"), TEXT, TEXT.replaceAll("= 0x", "= 0x1"));
    const panel = panelIn(page);
    await expect(panel).toContainText("10 differences");
    await expect(panel.getByRole("button", { name: "Current // mine" })).toBeInViewport({
      ratio: 1,
    });
    const second = panel.getByRole("group", { name: "DMA0_CTRL start Reset" });
    await expect(second.getByRole("button").last()).toBeInViewport({ ratio: 1 });
    const last = panel.getByRole("group", { name: "DMA0_MASK dma0_mask_value Reset" });
    const list = panel.getByRole("list").locator("..");
    await expect(async () => {
      await list.evaluate((scroll) => scroll.scrollTo(0, scroll.scrollHeight));
      await expect(last).toBeInViewport({ ratio: 1, timeout: 100 });
    }).toPass();
  });
}

test("each of many differences has its own choice", async ({ page, disk }) => {
  const path = join(disk, "chip.rdl");
  const before = chip(120);
  await compareWith(page, path, before, before.replaceAll("mode[3:1] = 0x2", "mode[3:1] = 0x5"));
  const panel = panelIn(page);
  await expect(panel).toContainText("121 differences");
  expect(await panel.getByRole("group").count()).toBeLessThan(40);
  const list = panel.getByRole("list");
  const wanted = panel.getByRole("group", { name: "DMA13_LIMIT mode Reset" });
  await expect(async () => {
    await list.locator("..").evaluate((scroll) => scroll.scrollBy(0, 1500));
    await expect(wanted).toBeVisible({ timeout: 50 });
  }).toPass();
  await wanted.getByRole("button", { name: "Disk 0x5" }).click();
  await panel.getByRole("button", { name: "Apply" }).click();
  await page.keyboard.press("Control+s");
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
  const saved = await readFile(path, "utf8");
  expect(saved.match(/mode\[3:1\] = 0x5/gu)).toHaveLength(1);
  expect(saved).toHaveLength(`// mine\n${before}`.length);
});

test("the panel of one difference is as high as what it shows", async ({ page, disk }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await compareWith(page, join(disk, "chip.rdl"), TEXT, `// theirs\n${TEXT}`);
  await expect(panelIn(page)).toContainText("1 difference");
  const panel = await panelIn(page).boundingBox();
  const list = await panelIn(page).getByRole("group").last().boundingBox();
  const end = (list?.y ?? 0) + (list?.height ?? 0);
  expect((panel?.y ?? 0) + (panel?.height ?? 0) - end).toBeLessThan(40);
});

test("each key works while the user compares", async ({ page, disk }) => {
  await compareWith(page, join(disk, "chip.rdl"), TEXT, TEXT.replaceAll("= 0x", "= 0x1"));
  const panel = panelIn(page);
  const choice = panel
    .getByRole("group", { name: "DMA0_CTRL start Reset" })
    .getByRole("button")
    .last();
  await choice.click();
  await expect(choice).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("?");
  await page.keyboard.press("Escape");
  await expect(choice).toBeFocused();
  await page.keyboard.press("/");
  await page.keyboard.press("Escape");
  await page.keyboard.press("F8");
  await page.keyboard.press("Control+.");
  // The file changed, so Save asks for the choices that the user is making.
  await page.keyboard.press("Control+s");
  await expect(choice).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Control+e");
  await expect(panel).toHaveCount(0);
  await expect(editor(page)).toBeFocused();
  await page.getByRole("button", { name: "Compare" }).click();
  await expect(panel).toContainText("10 differences");
  await page.keyboard.press("Control+z");
  // The panel starts again with the text after the undo.
  await expect(panel).toContainText("Current // mineaddrmap");
});

test("a question of the map comes back after Compare", async ({ page, disk }) => {
  await compareWith(page, join(disk, "chip.rdl"), TEXT, `// theirs\n${TEXT}`);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+e");
  await registerIn(page, "DMA0_MASK").focus();
  await page.keyboard.press("@");
  await page.keyboard.type("44");
  await page.getByRole("button", { name: "Compare" }).click();
  await expect(panelIn(page)).toBeVisible();
  await expect(strip(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(panelIn(page)).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Destination address" })).toHaveValue("44");
  await page.keyboard.press("Escape");
  await expect(strip(page)).toHaveCount(0);
  await expect(registerIn(page, "DMA0_MASK")).toBeFocused();
});

test("several choices of other lengths land where they belong", async ({ page, disk }) => {
  const path = join(disk, "chip.rdl");
  const theirs = TEXT.replaceAll("mode[3:1] = 0x2", "mode[3:1] = 0b101");
  await compareWith(page, path, TEXT, theirs);
  for (const register of ["DMA0_CTRL", "DMA0_STATUS", "DMA0_MASK"]) {
    const choice = panelIn(page).getByRole("group", { name: `${register} mode Reset` });
    await choice.getByRole("button", { name: "Disk 0b101" }).click();
  }
  await page.getByRole("button", { name: "Apply" }).click();
  await page.keyboard.press("Control+s");
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
  expect(await readFile(path, "utf8")).toBe(`// mine\n${theirs}`);
});

test("a choice does not outlast the text that it was about", async ({ page, disk }) => {
  const path = join(disk, "chip.rdl");
  await openOnDisk(page, path);
  await page.keyboard.press("Control+e");
  await editor(page).press("Control+End");
  await page.keyboard.type("// end");
  await typeFirst(page, "/* mine */ ");
  await writeFile(path, TEXT.replace("mode[3:1] = 0x2", "mode[3:1] = 0x3"));
  await look(page);
  await page.getByRole("button", { name: "Compare" }).click();
  const mode = panelIn(page).getByRole("group", { name: "DMA0_CTRL mode Reset" });
  await mode.getByRole("button", { name: /^Disk/u }).click();
  await page.keyboard.press("Control+z");
  await expect(panelIn(page)).toContainText("2 differences");
  await expect(mode.getByRole("button", { name: /^Current/u })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await panelIn(page).getByRole("button", { name: "Apply" }).click();
  await expectNoStrip(page);
  await page.keyboard.press("Control+s");
  await expect.poll(() => readFile(path, "utf8")).toBe(`${TEXT}// end`);
});

test("other line endings are one difference", async ({ page, disk }) => {
  const path = join(disk, "chip.rdl");
  await compareWith(page, path, TEXT, TEXT.replaceAll("\n", "\r\n"));
  const panel = panelIn(page);
  await expect(panel).toContainText("2 differences");
  const endings = panel.getByRole("group", { name: "Line endings" });
  await expect(endings.getByRole("button")).toHaveText(["Current LF", "Disk CRLF"]);
  await endings.getByRole("button", { name: "Disk CRLF" }).click();
  await panel.getByRole("button", { name: "Apply" }).click();
  await page.keyboard.press("Control+s");
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
  expect(await readFile(path, "utf8")).toBe(`// mine\n${TEXT}`.replaceAll("\n", "\r\n"));
});

test("Undo to the text of the disk ends the recovery and its Compare", async ({ page }) => {
  await open(page, TEXT);
  await typeFirst(page, "// mine\n");
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl, unsaved");
  await showRecent(page);
  await dropFile(page, TEXT);
  await page.getByRole("button", { name: "Compare" }).click();
  await expect(panelIn(page)).toContainText("1 difference");
  await expect(async () => {
    await page.keyboard.press("Control+z");
    await expect(fileIn(page)).toHaveAccessibleName("chip.rdl", { timeout: 100 });
  }).toPass();
  await expect(panelIn(page)).toHaveCount(0);
  await expectNoStrip(page);
  await typeFirst(page, "// new\n");
  await expect(editor(page)).toContainText("// new");
  await expectNoStrip(page);
  await expect(panelIn(page)).toHaveCount(0);
});

test("the open source keeps the text of the document after Apply, Undo, Redo and typing", async ({
  page,
  disk,
}) => {
  const path = join(disk, "chip.rdl");
  const theirs = TEXT.replaceAll("mode[3:1] = 0x2", "mode[3:1] = 0b101");
  await compareWith(page, path, TEXT, theirs);
  const lines = editor(page).locator(".cm-line");
  const expectSource = (text: string) =>
    expect(async () =>
      expect((await lines.allTextContents()).join("\n")).toBe(`// mine\n${text}`),
    ).toPass({ timeout: 3000 });
  for (const choice of await panelIn(page).getByRole("button", { name: "Disk 0b101" }).all())
    await choice.click();
  await page.getByRole("button", { name: "Apply" }).click();
  await expectSource(theirs);
  await page.keyboard.press("Control+z");
  await expectSource(TEXT);
  await page.keyboard.press("Control+Shift+z");
  await expectSource(theirs);
  // The last change is the first one in the text.
  const typed = theirs.replace("0b101", "0b101 /* x */");
  await editor(page).focus();
  await page.keyboard.type(" /* x */");
  await expectSource(typed);
  await page.keyboard.press("Control+s");
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
  expect(await readFile(path, "utf8")).toBe(`// mine\n${typed}`);
});
