import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { chip, editor, fieldIn, fileIn, open, registerIn, start } from "./chip.ts";

function commands(page: Page) {
  return page.getByRole("combobox", { name: "Commands" });
}

async function search(page: Page, text: string) {
  await page.keyboard.press("Control+k");
  await page.keyboard.type(text);
  await expect(commands(page)).toHaveValue(text);
}

test("paste at startup, export JSON and return to Recent by keyboard", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await start(page);
  await page.evaluate((text) => navigator.clipboard.writeText(text), chip(1));
  await page.keyboard.press("Control+v");
  await expect(registerIn(page, "DMA0_CTRL")).toBeVisible();
  await search(page, "js");
  await expect(page.getByRole("option", { selected: true })).toHaveAccessibleName("Export JSON");
  const exported = page.waitForEvent("download");
  await page.keyboard.press("Enter");
  expect(JSON.parse(await readFile(await (await exported).path(), "utf8"))).toMatchObject({
    complete: true,
    roots: [{ children: [{ path: "chip.DMA0_CTRL" }] }],
  });
  await search(page, "rec");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Recent files" })).toBeVisible();
});

test("a narrow palette follows the arrows and Enter takes the selected export", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 420 });
  await open(page, chip(1));
  await page.keyboard.press("Control+k");
  const active = page.getByRole("option", { selected: true });
  await page.keyboard.press("ArrowUp");
  await expect(active).toBeInViewport({ ratio: 1 });
  await page.keyboard.type("export");
  await expect(active).toHaveAccessibleName("Export SystemRDL");
  await page.keyboard.press("ArrowDown");
  await expect(active).toHaveAccessibleName("Export JSON");
  await page.keyboard.press("ArrowUp");
  await expect(active).toHaveAccessibleName("Export SystemRDL");
  await page.keyboard.press("ArrowUp");
  await expect(active).toBeInViewport({ ratio: 1 });
  const exported = page.waitForEvent("download");
  await page.keyboard.press("Enter");
  expect((await exported).suggestedFilename()).toBe("chip.csv");
});

test("an unavailable command cannot run and Escape restores the source selection", async ({
  page,
}) => {
  await page.clock.install({ time: 0 });
  await open(page, chip(1));
  await page.keyboard.press("Control+e");
  await expect(editor(page)).toBeFocused();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("Shift+End");
  await search(page, "redo");
  await page.keyboard.press("Enter");
  await expect(commands(page)).toBeFocused();
  await expect(page.getByRole("option")).toHaveCount(0);
  // The first keys can arrive before any focus timer runs.
  await page.clock.pauseAt(60_000);
  await page.keyboard.press("Escape");
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type("addrmap next {");
  await page.clock.resume();
  await expect(editor(page).locator(".cm-line").first()).toHaveText("addrmap next {");
});

test("Find leads to a field and commands preserve its invalid draft and selection", async ({
  page,
}) => {
  await open(page, chip(1));
  await search(page, "find");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("textbox", { name: "Find" })).toBeFocused();
  await page.keyboard.type("mode");
  await page.keyboard.press("Enter");
  const field = fieldIn(page, "mode");
  await expect(field).toBeFocused();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("9bad");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await page.keyboard.press("Home");
  await page.keyboard.press("Shift+ArrowRight");
  await search(page, "js");
  await page.keyboard.press("Escape");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("9bad");
  await page.keyboard.type("x");
  await expect(fieldIn(page, "xbad")).toHaveValue("xbad");
  await page.keyboard.press("Meta+k");
  await expect(commands(page)).toBeFocused();
  await page.keyboard.press("Meta+k");
  await expect(fieldIn(page, "xbad")).toBeFocused();
  await expect(fieldIn(page, "xbad")).toHaveValue("xbad");
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
});

test("an invalid field blocks a command that would move focus", async ({ page }) => {
  await open(page, chip(1));
  await page.keyboard.press("/");
  await page.keyboard.type("mode");
  await page.keyboard.press("Enter");
  const field = fieldIn(page, "mode");
  await expect(field).toBeFocused();
  await page.keyboard.type("9bad");
  await search(page, "find");
  await page.keyboard.press("Enter");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("9bad");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await page.keyboard.press("Escape");
  await search(page, "prope");
  await expect(page.getByRole("option", { name: "Properties", selected: true })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("group", { name: "Field properties" })).toBeVisible();
});

test("Reset opens the selected field and Close asks before discarding a bad draft", async ({
  page,
}) => {
  await open(page, chip(1));
  await page.keyboard.press("/");
  await page.keyboard.type("mode");
  await page.keyboard.press("Enter");
  await expect(fieldIn(page, "mode")).toBeFocused();
  await search(page, "reset");
  await page.keyboard.press("Enter");
  const reset = page.getByRole("textbox", { name: "mode reset" });
  await expect(reset).toBeFocused();
  await page.keyboard.type("999");
  await expect(reset).toHaveAttribute("aria-invalid", "true");

  const close = page.getByRole("button", { name: "Close file" });
  for (const discard of [false, true]) {
    const question = page.waitForEvent("dialog");
    const leaving = close.click();
    const dialog = await question;
    expect(dialog.message()).toBe("Discard edits?");
    if (discard) await dialog.accept();
    else await dialog.dismiss();
    await leaving;
    if (!discard) {
      await expect(reset).toBeFocused();
      await expect(reset).toHaveValue("999");
    }
  }
  await expect(page.getByRole("heading", { name: "Recent files" })).toBeVisible();
});

test("commands follow the groups and the open register", async ({ page }) => {
  await open(page, chip(2));
  const first = registerIn(page, "DMA0_CTRL");
  const option = page.getByRole("option", { selected: true });
  await search(page, "collapse");
  await expect(option).toHaveAccessibleName("Collapse all");
  await page.keyboard.press("Enter");
  await expect(first).toBeHidden();
  await search(page, "expand");
  await expect(option).toHaveAccessibleName("Expand all");
  await page.keyboard.press("Enter");
  await expect(first).toBeVisible();

  await search(page, "group");
  await expect(page.getByRole("option", { name: "Edit group" })).toHaveCount(0);
  await expect(option).toHaveAccessibleName("Group registers");
  await page.keyboard.press("Enter");
  const group = page.getByRole("button", { name: "Group registers" });
  await expect(group).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(group).toHaveAttribute("aria-pressed", "false");

  await page.keyboard.press("/");
  await page.keyboard.type("mode");
  await page.keyboard.press("Enter");
  await expect(fieldIn(page, "mode")).toBeFocused();
  await search(page, "edit gr");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("textbox", { name: /^Group/u })).toBeFocused();
});

test("a partly folded map offers both Collapse all and Expand all", async ({ page }) => {
  await open(page, chip(2).replace("0x20210004", "0x20220000"));
  await search(page, "collapse");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  const first = registerIn(page, "DMA0_CTRL");
  const second = registerIn(page, "DMA0_STATUS");
  await expect(first).toBeVisible();
  await expect(second).toBeHidden();
  await expect(page.getByRole("button", { name: "Expand all" })).toBeVisible();

  await search(page, "all");
  await expect(page.getByRole("option", { name: "Expand all" })).toBeVisible();
  await expect(page.getByRole("option", { name: "Collapse all" })).toBeVisible();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("collapse");
  await page.keyboard.press("Enter");
  await expect(first).toBeHidden();
  await expect(second).toBeHidden();

  await search(page, "all");
  await expect(page.getByRole("option", { name: "Collapse all" })).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(first).toBeVisible();
  await expect(second).toBeVisible();
});

test("Close and Recent find the same command to return to Recent files", async ({ page }) => {
  await open(page, chip(1));
  await search(page, "recent");
  const option = page.getByRole("option");
  await expect(option).toHaveCount(1);
  const label = await option.innerText();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("close");
  await expect(option).toHaveText([label]);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Recent files" })).toBeVisible();
});
