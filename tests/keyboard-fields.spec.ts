import { expect, type Locator, type Page } from "@playwright/test";
import { box, chip, strip, fieldIn, holdReplies, open, registerIn, test, textOf } from "./chip.ts";

async function keys(page: Page, ...sequence: string[]) {
  for (const key of sequence) await page.keyboard.press(key);
}

async function visibleFocus(page: Page, control: Locator) {
  await expect(control).toBeFocused();
  await expect(control).toBeInViewport({ ratio: 1 });
  const bottom = await control.evaluate((el) => el.getBoundingClientRect().bottom);
  expect(bottom).toBeLessThanOrEqual(
    await strip(page).evaluate((el) => el.getBoundingClientRect().top),
  );
}

test("Escape returns to the register and Properties keeps the field found by name", async ({
  page,
}) => {
  await open(page, chip(2));
  await page.keyboard.press("/");
  await page.keyboard.type("mode");
  await page.keyboard.press("Enter");
  await expect(fieldIn(page, "mode")).toBeFocused();
  const sibling = registerIn(page, "DMA0_STATUS");
  await expect(sibling).toBeHidden();
  await page.keyboard.press("Escape");
  const register = registerIn(page, "DMA0_CTRL");
  await expect(register).toBeFocused();
  await page.keyboard.press("p");
  const panel = page.getByRole("group", { name: "Field properties" });
  await expect(panel.getByRole("button", { name: "Field mode", exact: true })).toHaveAttribute(
    "aria-current",
    "true",
  );
  await expect(box(page, "Description")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(register).toBeFocused();
  await expect(page.getByRole("row", { name: /mode/u })).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("Escape");
  await expect(register).toBeFocused();
  await expect(sibling).toBeVisible();
  await expect(fieldIn(page, "mode")).toBeHidden();
});

test("the open register selects a field, edits it, and returns to map navigation", async ({
  page,
}) => {
  await open(page, chip(3));
  const register = registerIn(page, "DMA0_CTRL");
  await register.press("Enter");
  await keys(page, "ArrowDown", "ArrowDown", "ArrowDown", "ArrowUp");
  await expect(register).toBeFocused();
  await expect(register).toHaveAccessibleDescription("mode [3:1]");
  await expect(page.getByRole("row", { name: /mode/u })).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("Enter");
  await expect(fieldIn(page, "mode")).toBeFocused();
  await page.keyboard.type("newMode");
  await page.keyboard.press("Escape");
  await expect(fieldIn(page, "mode")).toHaveValue("mode");
  await expect(fieldIn(page, "mode")).toBeFocused();
  await keys(page, "Escape", "Escape", "ArrowDown");
  await expect(registerIn(page, "DMA0_STATUS")).toBeFocused();
  expect(await textOf(page)).toBe(chip(3));
});

test("edits stay in their column and Shift+Arrow selects text", async ({ page }) => {
  await open(page, chip(1));
  await registerIn(page, "DMA0_CTRL").press("i");
  await page.keyboard.type("count");
  await page.keyboard.press("ArrowDown");
  await expect(fieldIn(page, "mode")).toBeFocused();
  await keys(page, "End", "Shift+ArrowLeft");
  await page.keyboard.type("x");
  await page.keyboard.press("Enter");
  await expect(fieldIn(page, "start")).toBeFocused();
  await page.keyboard.type("go");
  await page.keyboard.press("Shift+Enter");
  await expect(fieldIn(page, "modx")).toBeFocused();
  await keys(page, "Escape", "r");
  await page.keyboard.type("5");
  await page.keyboard.press("ArrowUp");
  await expect(box(page, "count reset")).toBeFocused();
  await page.keyboard.type("7");
  await page.keyboard.press("Enter");
  await expect(box(page, "modx reset")).toBeFocused();
  await expect
    .poll(() => textOf(page))
    .toBe(
      chip(1)
        .replace("mode[3:1] = 0x2", "modx[3:1] = 0x5")
        .replace("start[", "go[")
        .replace("dma0_ctrl_value[31:16] = 0x0", "count[31:16] = 0x7"),
    );
});

test("Tab walks field controls in both directions and exits the row at either end", async ({
  page,
}) => {
  await open(page, chip(1));
  const register = registerIn(page, "DMA0_CTRL");
  await register.press("s");
  const access = page.getByRole("combobox", { name: "dma0_ctrl_value SW" });
  await expect(access).toBeFocused();
  await keys(page, "Shift+Tab", "Shift+Tab");
  await expect(box(page, "dma0_ctrl_value bits")).toBeFocused();
  const add = page.getByRole("button", { name: "+ Field" });
  await page.keyboard.press("Shift+Tab");
  await visibleFocus(page, add);
  await page.keyboard.press("Shift+Tab");
  await visibleFocus(page, register);
  await page.keyboard.press("Tab");
  await visibleFocus(page, add);
  await page.keyboard.press("Tab");
  await visibleFocus(page, fieldIn(page, "dma0_ctrl_value"));
  await register.press("h");
  await expect(page.getByRole("combobox", { name: "dma0_ctrl_value HW" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(box(page, "dma0_ctrl_value reset")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: /dma0_ctrl_value reset enum/u })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("table", { name: "Fields" }).locator(":focus")).toHaveCount(0);
  await page.keyboard.press("Shift+Tab");
  await visibleFocus(page, fieldIn(page, "dma0_ctrl_value"));
});

test("Decode joins Hex value to the top of the value column", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 460 });
  await open(page, chip(1));
  await registerIn(page, "DMA0_CTRL").press("d");
  const word = box(page, "Hex value");
  const top = box(page, "dma0_ctrl_value value");
  await visibleFocus(page, word);
  await page.keyboard.type("ABCD0005");
  await page.keyboard.press("ArrowDown");
  await visibleFocus(page, top);
  await expect(top).toHaveValue("0xABCD");
  await page.keyboard.type("0x1234");
  await page.keyboard.press("ArrowUp");
  await visibleFocus(page, word);
  await expect(word).toHaveValue("0x12340005");
  await page.keyboard.press("ArrowUp");
  await expect(word).toBeFocused();
  await keys(page, "ArrowDown", "ArrowDown");
  await visibleFocus(page, box(page, "mode value"));
  await keys(page, "ArrowDown", "ArrowDown");
  await visibleFocus(page, box(page, "start value"));
  await keys(page, "ArrowUp", "ArrowUp", "ArrowUp");
  await visibleFocus(page, word);
  expect(await textOf(page)).toBe(chip(1));
});

test("Decode keeps an invalid value focused when crossing between word and field", async ({
  page,
}) => {
  await open(page, chip(1));
  await registerIn(page, "DMA0_CTRL").press("d");
  const word = box(page, "Hex value");
  await page.keyboard.type("ZZ");
  await page.keyboard.press("ArrowDown");
  await expect(word).toBeFocused();
  await expect(word).toHaveValue("ZZ");
  await expect(word).toHaveAttribute("aria-invalid", "true");
  await keys(page, "Escape", "ArrowDown");
  const top = box(page, "dma0_ctrl_value value");
  await expect(top).toBeFocused();
  await page.keyboard.type("65536");
  await page.keyboard.press("ArrowUp");
  await expect(top).toBeFocused();
  await expect(top).toHaveValue("65536");
  await expect(top).toHaveAttribute("aria-invalid", "true");
  await expect(word).toHaveValue("0x00000004");
});

test("Decode exits before the register and never writes a reset", async ({ page }) => {
  await open(page, chip(1));
  const register = registerIn(page, "DMA0_CTRL");
  await register.press("d");
  await page.keyboard.type("FFFF");
  await page.keyboard.press("Enter");
  await expect(box(page, "mode value")).toHaveValue("0x7");
  await page.keyboard.press("Escape");
  await expect(register).toBeFocused();
  await expect(box(page, "mode reset")).toHaveValue("0x2");
  await page.keyboard.press("Escape");
  await expect(register).toHaveAttribute("aria-expanded", "false");
  expect(await textOf(page)).toBe(chip(1));
});

test("a jump reveals a distant field above the strip on a short phone", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 568 });
  const fields = Array.from({ length: 20 }, (_, i) => `field {} f${i}[${i}:${i}];`).join(" ");
  await open(page, chip(400).replace("};\n", `reg { ${fields} } LAST;\n};\n`));
  await registerIn(page, "DMA0_CTRL").focus();
  await keys(page, "End", "F2");
  await visibleFocus(page, box(page, "Register name"));
  await keys(page, "Escape", "a");
  await visibleFocus(page, box(page, "Address"));
  await keys(page, "Escape", "ArrowUp");
  await expect(registerIn(page, "LAST")).toBeFocused();
  await expect(page.getByRole("row", { name: /\bf0\b/u })).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("[");
  await visibleFocus(page, box(page, "f0 bits"));
  await keys(page, "Escape", "p");
  await visibleFocus(page, box(page, "Description"));
  await keys(page, "Escape", "Escape");
  await visibleFocus(page, registerIn(page, "LAST"));
});

test("a field name can start before the add finishes and continue in the new box", async ({
  page,
}) => {
  await open(page, chip(1));
  const release = await holdReplies(page);
  await page.keyboard.type("fGO_X");
  await page.keyboard.press("Backspace");
  const composed = await registerIn(page, "DMA0_CTRL").evaluate((button) =>
    button.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "k",
        bubbles: true,
        cancelable: true,
        isComposing: true,
      }),
    ),
  );
  expect(composed).toBe(true);
  await release();
  await expect(fieldIn(page, "GO_")).toBeFocused();
  await page.keyboard.type("7");
  await page.keyboard.press("Enter");
  await expect.poll(() => textOf(page)).toContain("GO_7[4:4]");
});

test("Enter locks the pending name and direction until the worker replies", async ({ page }) => {
  await open(page, chip(1));
  await registerIn(page, "DMA0_CTRL").focus();
  const release = await holdReplies(page);
  await page.keyboard.type("fGO");
  await keys(page, "Enter", "r", "f", "Backspace", "Shift+Enter");
  await release();
  await expect(fieldIn(page, "mode")).toBeFocused();
  await expect.poll(() => textOf(page)).toContain("GO[4:4]");
});

test("Escape drops a pending field and its name before another add", async ({ page }) => {
  await open(page, chip(1));
  const register = registerIn(page, "DMA0_CTRL");
  await register.focus();
  const release = await holdReplies(page);
  await page.keyboard.type("fDROP");
  await page.keyboard.press("Escape");
  await release();
  await expect(register).toBeFocused();
  await page.keyboard.press("f");
  await expect(fieldIn(page, "FIELD_4")).toBeFocused();
  await expect(fieldIn(page, "FIELD_4")).toHaveValue("FIELD_4");
  await expect.poll(() => textOf(page)).not.toContain("DROP");
});

test("a pending field cannot rename a field in a different register", async ({ page }) => {
  await open(page, chip(2).replace("dma0_status_value", "FIELD_4"));
  await registerIn(page, "DMA0_CTRL").focus();
  const release = await holdReplies(page);
  await page.keyboard.type("fSTOP");
  await page.getByRole("button", { name: "Next register" }).click();
  await expect(box(page, "Register name")).toHaveValue("DMA0_STATUS");
  await release();
  await expect(fieldIn(page, "FIELD_4")).toHaveValue("FIELD_4");
  await expect.poll(() => textOf(page)).toContain("FIELD_4[4:4]");
  await expect(fieldIn(page, "FIELD_4")).toHaveValue("FIELD_4");
});

test("a focus change while opening the new row discards its pending name", async ({ page }) => {
  await open(page, chip(1));
  const release = await holdReplies(page);
  await page.keyboard.type("fSTALE");
  const other = fieldIn(page, "dma0_ctrl_value");
  await other.evaluate((input) => {
    document.addEventListener("focusin", () => queueMicrotask(input.focus.bind(input)), {
      once: true,
    });
  });
  await release();
  await expect(other).toBeFocused();
  await expect(fieldIn(page, "FIELD_4")).toHaveValue("FIELD_4");
});

test("the enum jump keeps letters typed while the worker prepares the choices", async ({
  page,
}) => {
  const text = `enum mode_e { off = 0; idle = 1; run = 2; };
addrmap top { reg { field {} mode[2] = 1; } CTRL; };
`;
  await open(page, text);
  await registerIn(page, "CTRL").focus();
  const release = await holdReplies(page);
  await page.keyboard.type("eru");
  await expect(page.getByRole("button", { name: /mode reset enum/u })).toBeFocused();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await release();
  await expect(page.getByRole("menuitem", { name: /mode_e::run/u })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect
    .poll(() => textOf(page))
    .toBe(text.replace("mode[2] = 1", "mode[2] = bit'(mode_e::run)"));
});

test("a paged map keeps its anchor until an arrow chooses a visible register", async ({ page }) => {
  await open(page, chip(300));
  const first = registerIn(page, "DMA0_CTRL");
  await first.focus();
  await keys(page, "PageDown", "PageDown");
  await expect(first).toBeFocused();
  await expect(first).not.toBeInViewport();
  const viewport = page.locator("#registers");
  const before = await viewport.evaluate((el) => el.scrollTop);
  await page.keyboard.press("ArrowDown");
  const next = page.getByRole("button", { name: /^DMA/u }).and(page.locator(":focus"));
  await visibleFocus(page, next);
  expect(await viewport.evaluate((el) => el.scrollTop)).toBeGreaterThanOrEqual(before - 48);
});
