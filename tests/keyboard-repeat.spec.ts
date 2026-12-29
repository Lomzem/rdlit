import { expect, type Page } from "@playwright/test";
import { box, editor, open, registerIn, test, textOf } from "./chip.ts";

const TEXT = `addrmap top {
  regfile {
    reg { field { sw = rw; hw = r; } mode[2]; } CFG @ 0x0;
    reg { field {} F; } REG_3 @ 0x8;
  } PORT @ 0x100;
};
`;

async function newEnum(page: Page) {
  await open(page, TEXT);
  await registerIn(page, "CFG").press("Enter");
  await page.keyboard.press("p");
  await expect(box(page, "Description")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: /^Enum encoding\b/u })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "New enum" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(box(page, "Enum name")).toBeFocused();
}

test("four enum names need no Tabs and Enter sets the whole enum in one step", async ({ page }) => {
  await newEnum(page);
  for (const [row, name] of ["off", "slow", "fast", "test"].entries()) {
    await page.keyboard.press(row < 2 ? "ArrowDown" : "Shift+Enter");
    await expect(box(page, `Value ${row} name`)).toBeFocused();
    await page.keyboard.type(name);
  }
  await page.keyboard.press("Shift+Enter");
  await expect(box(page, "Value 3 name")).toBeFocused();
  await expect(box(page, "Value 4 name")).toHaveCount(0);
  await page.keyboard.press("Enter");
  const encoding = page.getByRole("button", { name: /^Enum encoding\b/u });
  await expect(encoding).toHaveAccessibleName("Enum encoding mode_e");
  await expect(encoding).toBeFocused();
  const source = await textOf(page);
  expect(source.replaceAll(/\s+/gu, " ")).toContain(
    "enum mode_e { off = 0x0; slow = 0x1; fast = 0x2; test = 0x3; };",
  );
  expect(source).toContain("encode = mode_e;");
  await page.keyboard.press("Control+z");
  await expect(encoding).toHaveAccessibleName("Enum encoding");
  expect(await textOf(page)).toBe(TEXT);
});

test("enum arrows keep the column and Escape discards all values", async ({ page }) => {
  await newEnum(page);
  await page.keyboard.press("Tab");
  await expect(box(page, "Value 0")).toBeFocused();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("2");
  await page.keyboard.press("ArrowDown");
  await expect(box(page, "Value 1")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(box(page, "Value 0")).toBeFocused();
  await expect(box(page, "Value 0")).toHaveValue("2");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(box(page, "Value 0")).toBeFocused();
  await page.keyboard.down("Shift");
  await page.keyboard.down("Enter");
  await expect(box(page, "Value 2 name")).toBeFocused();
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await page.keyboard.up("Shift");
  await expect(box(page, "Value 2")).toHaveValue("0x3");
  await expect(box(page, "Value 3")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: /^Enum encoding\b/u })).toBeFocused();
  expect(await textOf(page)).toBe(TEXT);
});

test("successive registers stay inside the same regfile, skip occupied slots and undo separately", async ({
  page,
}) => {
  await open(page, TEXT);
  await registerIn(page, "CFG").press("n");
  const name = box(page, "New register name");
  const address = box(page, "New address");
  await expect(name).toBeFocused();
  await expect(address).toHaveValue("0x0000_0104");
  await page.keyboard.type("DATA");
  await page.keyboard.down("Shift");
  await page.keyboard.down("Enter");
  await expect(name).toHaveValue("REG_4");
  await expect(name).toBeFocused();
  await expect(address).toHaveValue("0x0000_010C");
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await page.keyboard.up("Shift");
  await page.keyboard.type("STATUS");
  await expect(name).toHaveValue("STATUS");
  await page.keyboard.press("Tab");
  await expect(address).toBeFocused();
  await page.keyboard.press("Shift+Enter");
  await expect(address).toHaveValue("0x0000_0110");
  await expect(name).toBeFocused();
  await page.keyboard.type("UNSAVED");
  await expect(name).toHaveValue("UNSAVED");
  await page.keyboard.press("Escape");
  await expect(name).toHaveCount(0);
  await expect(registerIn(page, "STATUS")).toBeFocused();
  const source = await textOf(page);
  expect(source).toMatch(/\} DATA @ 0x4;.*\} STATUS @ 0x[cC];.*\} PORT @ 0x100;/su);
  expect(source).not.toMatch(/UNSAVED|REG_4/u);
  await page.keyboard.press("Control+z");
  await expect(registerIn(page, "STATUS")).toHaveCount(0);
  expect(await textOf(page)).toContain("} DATA @ 0x4;");
  await page.keyboard.press("Control+z");
  await expect.poll(() => textOf(page)).toBe(TEXT);
});

test("invalid registers keep the bad input selected and plain Enter ends entry", async ({
  page,
}) => {
  await open(page, TEXT);
  await registerIn(page, "CFG").press("n");
  const name = box(page, "New register name");
  const address = box(page, "New address");
  await expect(name).toBeFocused();
  await page.keyboard.type("CFG");
  await page.keyboard.press("Shift+Enter");
  await expect(name).toHaveAttribute("aria-invalid", "true");
  await expect(name).toBeFocused();
  await page.keyboard.type("DATA");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Control+a");
  await page.keyboard.type("100");
  await page.keyboard.press("Shift+Enter");
  await expect(address).toHaveAccessibleDescription("In use by CFG");
  await expect(address).toBeFocused();
  await page.keyboard.type("110");
  await page.keyboard.press("Shift+Enter");
  await expect(address).toHaveValue("0x0000_0114");
  await expect(name).toBeFocused();
  await page.keyboard.type("NEXT");
  await page.keyboard.press("Enter");
  await expect(name).toHaveCount(0);
  await expect(registerIn(page, "NEXT")).toBeFocused();
  await expect(registerIn(page, "NEXT")).toHaveAttribute("aria-expanded", "true");
  expect(await textOf(page)).toMatch(/\} DATA @ 0x10;.*\} NEXT @ 0x14;/su);
});

for (const next of ["Escape", "Source"]) {
  test(`${next} during register creation prevents the next prompt`, async ({ page }) => {
    await open(page, TEXT);
    await registerIn(page, "CFG").press("n");
    const name = box(page, "New register name");
    await expect(name).toBeFocused();
    await page.keyboard.type("DATA");
    // Deliver both keys in one task, before the Worker can answer.
    await name.evaluate((input, action) => {
      const press = (key: string, modifiers: KeyboardEventInit = {}) =>
        input.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...modifiers }),
        );
      press("Enter", { shiftKey: true });
      if (action === "Escape") press("Escape");
      else press("e", { ctrlKey: true });
    }, next);
    if (next === "Escape") {
      await expect(registerIn(page, "CFG")).toBeFocused();
      expect(await textOf(page)).toBe(TEXT);
    } else {
      await expect(editor(page)).toContainText("} DATA @ 0x4;");
      await expect(editor(page)).toBeFocused();
      await page.keyboard.press("Control+e");
      await expect(editor(page)).toHaveCount(0);
    }
    await expect(name).toHaveCount(0);
  });
}
