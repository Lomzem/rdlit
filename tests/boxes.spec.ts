import { expect, type Page } from "@playwright/test";
import { box, chip, open, registerIn, test, textOf, typeFirst } from "./chip.ts";

/** The keys of undo and redo, first with nothing to take back in the box. */
const KEYS = ["Control+z", "Control+y", "Control+Shift+z"];

const previous = (page: Page) => page.getByRole("textbox", { name: "Previous version" });

async function edit(page: Page) {
  await typeFirst(page, "// mine\n");
  await page.keyboard.press("Control+e");
}

async function openPaste(page: Page) {
  await page.keyboard.press("c");
  await page.getByRole("button", { name: "Compare with" }).click();
  await page.getByRole("button", { name: "Paste…" }).click();
}

const BOXES: Readonly<Record<string, (page: Page) => Promise<unknown>>> = {
  Find: (page) => page.keyboard.press("/"),
  "New register name": (page) => page.keyboard.press("n"),
  "New address": async (page) => {
    await page.keyboard.press("n");
    await box(page, "New address").focus();
  },
  "Destination address": (page) => page.keyboard.press("@"),
  "Previous version": openPaste,
};

test.describe("undo and redo stay in the box", () => {
  for (const [name, show] of Object.entries(BOXES)) {
    test(name, async ({ page }) => {
      await open(page, chip(3));
      await edit(page);
      await registerIn(page, "DMA0_STATUS").focus();
      await show(page);
      const focused = box(page, name);
      await expect(focused).toBeFocused();
      for (const key of KEYS) await page.keyboard.press(key);
      await page.keyboard.press("Control+a");
      await page.keyboard.type("0x1");
      for (const key of ["Control+z", "Control+z", ...KEYS]) await page.keyboard.press(key);
      await expect(focused).toBeFocused();
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      expect(await textOf(page)).toBe(`// mine\n${chip(3)}`);
    });
  }

  test("the older text", async ({ page }) => {
    await open(page, chip(3));
    await edit(page);
    await openPaste(page);
    await previous(page).fill(chip(3).replace("0x2;", "0x2"));
    await page.getByRole("button", { name: "Compare", exact: true }).click();
    await page.getByRole("button", { name: "View source" }).click();
    await expect(previous(page)).toBeFocused();
    for (const key of KEYS) await page.keyboard.press(key);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    expect(await textOf(page)).toBe(`// mine\n${chip(3)}`);
  });

  test("a value of a register", async ({ page }) => {
    await open(page, chip(3));
    await registerIn(page, "DMA0_STATUS").press("Enter");
    const reset = page.getByRole("textbox", { name: "mode reset" });
    await reset.fill("0x3");
    await reset.press("Enter");
    await expect.poll(() => textOf(page)).toContain("mode[3:1] = 0x3");
    await page.keyboard.press("Control+z");
    await expect(reset).toHaveValue("0x2");
    await reset.fill("0x1");
    await page.keyboard.press("Control+y");
    await expect(reset).toHaveValue("0x1");
    await page.keyboard.press("Control+z");
    await expect(reset).toHaveValue("0x2");
    expect(await textOf(page)).toBe(chip(3));
  });
});
