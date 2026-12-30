import { expect, type Locator, type Page } from "@playwright/test";
import { box, caretLine, chip, editor, fieldIn, open, registerIn, test, textOf } from "./chip.ts";

function button(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true });
}

async function openField(page: Page, segment: Locator, name: string) {
  await segment.hover();
  const label = page.locator(".pointed");
  await expect(label).toBeVisible();
  await expect(label).toContainText(name);
  await segment.click();
  await expect(fieldIn(page, name)).toBeFocused();
}

test("one click opens a field alone and Back restores its place in a long map", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, chip(400));
  await registerIn(page, "DMA0_CTRL").press("End");
  const register = registerIn(page, "DMA49_ENABLE");
  const neighbor = registerIn(page, "DMA49_TIMER");
  const overview = page.locator(".overview");
  await expect(neighbor).toBeInViewport();
  await expect(overview).toBeVisible();
  const top = () => register.evaluate((row) => row.getBoundingClientRect().top);
  const before = await top();

  await openField(page, register.locator('[data-field="0"]'), "dma49_enable_value");
  await expect(neighbor).toBeHidden();
  await expect(overview).toBeHidden();
  await button(page, "Back to registers").click();
  await expect(register).toBeFocused();
  await expect(neighbor).toBeInViewport();
  await expect(overview).toBeVisible();
  await expect.poll(top).toBe(before);
});

const sharedBits = `addrmap top {
  reg {
    field { sw = r; hw = w; } status[7:4];
    field { sw = w; hw = r; } command[7:4];
  } PORT;
};`;

for (const source of ["closed", "beside"]) {
  test(`read and write segments each open their own field with source ${source}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, sharedBits);
    if (source === "beside") {
      await page.keyboard.press("Control+e");
      await expect(editor(page)).toBeFocused();
    }
    const register = registerIn(page, "PORT");
    await openField(page, register.locator('[data-field][data-access="read"]'), "status");
    await button(page, "Back to registers").click();
    await openField(page, register.locator('[data-field][data-access="write"]'), "command");
  });
}

test("shared bits take the caret to each field in the source below", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, sharedBits);
  await page.keyboard.press("Control+e");
  await expect(editor(page)).toBeFocused();
  const register = registerIn(page, "PORT");
  await register.locator('[data-access="read"]').click();
  await expect.poll(() => caretLine(page)).toBe("3");
  await register.locator('[data-access="write"]').click();
  await expect.poll(() => caretLine(page)).toBe("4");
  await expect(register).toHaveAttribute("aria-expanded", "false");
});

test("the selected segment follows the field name highlight in both themes", async ({ page }) => {
  await open(page, sharedBits);
  const register = registerIn(page, "PORT");
  const read = register.locator('[data-access="read"]');
  const write = register.locator('[data-access="write"]');
  await register.press("Enter");
  await expect(register).toBeFocused();
  await page.keyboard.press("ArrowDown");
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(register).toHaveAccessibleDescription("status [7:4]");
    const color = await fieldIn(page, "status").evaluate((field) => getComputedStyle(field).color);
    await expect(read).toHaveCSS("outline-style", "solid");
    await expect(read).toHaveCSS("outline-color", color);
    await page.keyboard.press("ArrowDown");
    await expect(register).toHaveAccessibleDescription("command [7:4]");
    await expect(read).toHaveCSS("outline-style", "none");
    await expect(write).toHaveCSS("outline-style", "solid");
    await expect(write).toHaveCSS("outline-color", color);
    await page.keyboard.press("ArrowUp");
  }
});

test("the Registers heading clears the Collapse all button on a narrow phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await open(page, chip(3));
  const title = page.getByRole("heading", { name: "Registers", exact: true });
  const end = await title.evaluate((el) => {
    const text = document.createRange();
    text.selectNodeContents(el);
    return text.getBoundingClientRect().right;
  });
  const left = await button(page, "Collapse all").evaluate((el) => el.getBoundingClientRect().left);
  expect(left - end).toBeGreaterThanOrEqual(8);
});

for (const width of [320, 390]) {
  test(`a wide register leaves room above its bit numbers with and without source at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await open(page, "addrmap top { reg { regwidth = 64; field {} value[63:0]; } WIDE; };");
    const register = registerIn(page, "WIDE");
    const name = register.getByText("WIDE", { exact: true });
    const first = register.getByText("63", { exact: true });
    async function gap() {
      const bottom = await name.evaluate((el) => el.getBoundingClientRect().bottom);
      return (await first.evaluate((el) => el.getBoundingClientRect().top)) - bottom;
    }
    expect(await gap()).toBeGreaterThan(0);
    await register.click();
    await page.keyboard.press("Control+e");
    await expect(editor(page)).toBeFocused();
    await expect(name).toHaveCSS("text-decoration-line", "underline");
    expect(await gap()).toBeGreaterThanOrEqual(4);
  });
}

test("buttons and shortcuts skip a folded group and stop at either end", async ({ page }) => {
  await open(
    page,
    `property doc_group { type = string[]; component = reg; };
addrmap top {
  reg { field {} a; } FIRST;
  reg { field {} b; } MIDDLE;
  reg { field {} c; } LAST;
  MIDDLE->doc_group = '{"BUS"};
};`,
  );
  const group = button(page, "BUS, 1 register");
  await expect(registerIn(page, "MIDDLE")).toBeVisible();
  await group.click();
  await expect(registerIn(page, "MIDDLE")).toBeHidden();
  await registerIn(page, "FIRST").press("Enter");
  const previous = button(page, "Previous register");
  const next = button(page, "Next register");
  const name = box(page, "Register name");
  await expect(previous).toBeDisabled();
  await page.keyboard.press("Alt+Shift+ArrowUp");
  await expect(name).toHaveValue("FIRST");
  await next.click();
  await expect(name).toHaveValue("LAST");
  await expect(fieldIn(page, "c")).toBeVisible();
  await expect(next).toBeDisabled();
  await page.keyboard.press("Alt+Shift+ArrowDown");
  await expect(name).toHaveValue("LAST");
  await previous.click();
  await expect(name).toHaveValue("FIRST");
  await page.keyboard.press("Alt+Shift+ArrowDown");
  await expect(name).toHaveValue("LAST");
  await page.keyboard.press("Alt+Shift+ArrowUp");
  await expect(name).toHaveValue("FIRST");
  await button(page, "Back to registers").click();
  await expect(group).toHaveAttribute("aria-expanded", "false");
});

test("Back and stepping keep invalid drafts and commit corrected fields", async ({ page }) => {
  await open(page, chip(2));
  await registerIn(page, "DMA0_CTRL").press("Enter");
  const mode = fieldIn(page, "mode");
  await mode.fill("9bad");
  await expect(mode).toHaveAttribute("aria-invalid", "true");
  const back = button(page, "Back to registers");
  const next = button(page, "Next register");
  for (const attempt of [
    () => page.keyboard.press("Alt+Shift+ArrowDown"),
    () => next.press("Alt+Shift+ArrowDown"),
    () => back.click(),
    () => next.click(),
  ]) {
    await attempt();
    await expect(mode).toBeFocused();
    await expect(mode).toHaveValue("9bad");
    await expect(mode).toHaveAttribute("aria-invalid", "true");
  }
  await mode.fill("speed");
  const speed = fieldIn(page, "speed");
  await page.keyboard.press("Alt+Shift+ArrowDown");
  await expect(speed).toBeFocused();
  await expect(speed).toHaveValue("speed");
  await expect(box(page, "Register name")).toHaveValue("DMA0_CTRL");
  await next.click();
  await expect(box(page, "Register name")).toHaveValue("DMA0_STATUS");
  await mode.fill("state");
  await back.click();
  await expect(registerIn(page, "DMA0_STATUS")).toBeFocused();
  expect(await textOf(page)).toBe(chip(2).replace("mode[", "speed[").replace("mode[", "state["));
});

test("Properties and Declaration replace each other", async ({ page }) => {
  await open(page, chip(2));
  await registerIn(page, "DMA0_CTRL").press("p");
  const properties = page.getByRole("group", { name: "Field properties" });
  const declaration = page.getByLabel("Declaration");
  await expect(properties).toBeVisible();
  await button(page, "Declaration").click();
  await expect(declaration).toContainText("DMA0_CTRL");
  await expect(properties).toBeHidden();
  await button(page, "Properties").click();
  await expect(properties).toBeVisible();
  await expect(declaration).toBeHidden();
});
