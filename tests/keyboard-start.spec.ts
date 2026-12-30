import { expect, test } from "@playwright/test";
import {
  chip,
  dropFile,
  editor,
  fileIn,
  registerIn,
  showRecent,
  start,
  untilStored,
} from "./chip.ts";

test("N creates a file and the Keys button gives focus back on Escape", async ({ page }) => {
  await start(page);
  await page.keyboard.press("n");
  await expect(fileIn(page)).toHaveAccessibleName("new.rdl");
  await expect(page.getByRole("button", { name: "+ Register", exact: true })).toBeFocused();
  const keys = page.getByRole("button", { name: "Shortcut keys" });
  await expect(keys).toHaveAttribute("aria-keyshortcuts", "?");
  await page.keyboard.press("/");
  await expect(page.getByRole("textbox", { name: "Find" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(keys).toBeFocused();
  await page.keyboard.press("Enter");
  const help = page.getByRole("region", { name: "Keys" });
  await expect(help).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(keys).toBeFocused();
  await page.keyboard.press("?");
  await expect(help).toBeFocused();
});

test("Tab visits the start actions in order and O opens the browser picker", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await start(page);
  const chooser = page.waitForEvent("filechooser");
  await page.evaluate(() => Reflect.deleteProperty(globalThis, "showOpenFilePicker"));
  for (const [name, key] of [
    ["New", "N"],
    ["Open…", "O"],
    ["Paste…", "Control+V Meta+V"],
  ] as const) {
    await page.keyboard.press("Tab");
    const action = page.getByRole("button", { name, exact: true });
    await expect(action).toBeFocused();
    await expect(action).toBeInViewport({ ratio: 1 });
    await expect(action).toHaveAttribute("aria-keyshortcuts", key);
  }
  await page.keyboard.press("o");
  await (
    await chooser
  ).setFiles({ name: "picked.rdl", mimeType: "text/plain", buffer: Buffer.from(chip(1)) });
  await expect(fileIn(page)).toHaveAccessibleName("picked.rdl");
  await expect(registerIn(page, "DMA0_CTRL")).toBeVisible();
});

test("the arrows cross a screen of recent files and Enter opens the focused file", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 480 });
  await start(page);
  for (let i = 0; i < 12; i++) {
    await dropFile(page, chip(1), `map-${i}.rdl`);
    await expect(fileIn(page)).toHaveAccessibleName(`map-${i}.rdl`);
  }
  await showRecent(page);
  await page.reload();
  const file = (i: number) =>
    page.getByRole("button", { name: new RegExp(`^map-${i}\\.rdl,`, "u") });
  await expect(file(11)).toBeVisible();
  for (let i = 11; i >= 0; i--) {
    await page.keyboard.press("ArrowDown");
    await expect(file(i)).toBeFocused();
    await expect(file(i)).toBeInViewport({ ratio: 1 });
  }
  await page.keyboard.press("ArrowUp");
  await expect(file(1)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(fileIn(page)).toHaveAccessibleName("map-1.rdl");
});

test("Tab reaches Remove and the discard question keeps its keys until Escape", async ({
  page,
  context,
}) => {
  await start(page);
  await page.keyboard.press("n");
  await expect(fileIn(page)).toBeVisible();
  await page.keyboard.press("Control+e");
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type("// edits");
  await expect(fileIn(page)).toHaveAccessibleName("new.rdl, unsaved");
  await untilStored(page);
  const other = await context.newPage();
  await page.close();
  await start(other);
  const file = other.getByRole("button", { name: /^new\.rdl, unsaved/u });
  await expect(file).toBeVisible();
  await other.keyboard.press("ArrowDown");
  await expect(file).toBeFocused();
  await other.keyboard.press("Tab");
  await expect(other.getByRole("button", { name: "Remove new.rdl" })).toBeFocused();
  await other.keyboard.press("Enter");
  const cancel = other.getByRole("button", { name: "Cancel" });
  await expect(cancel).toBeFocused();
  await other.keyboard.press("ArrowUp");
  await other.keyboard.press("n");
  await expect(cancel).toBeFocused();
  await other.keyboard.press("Escape");
  await expect(cancel).toHaveCount(0);
  await expect(file).toBeVisible();
});

test("Close beside the filename returns to Recent by keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await start(page);
  await dropFile(page, chip(1));
  await expect(registerIn(page, "DMA0_CTRL")).toBeVisible();
  await page.keyboard.press("/");
  await page.keyboard.press("Shift+Tab");
  await expect(fileIn(page)).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  const close = page.getByRole("button", { name: "Close file" });
  await expect(close).toBeFocused();
  await expect(close).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Recent files" })).toBeVisible();
});
