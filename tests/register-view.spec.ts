import { expect, type Page } from "@playwright/test";
import { box, chip, fieldIn, open, registerIn, test, textOf } from "./chip.ts";

function button(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true });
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

  await register.getByText("dma49_enable_value", { exact: true }).click();
  await expect(fieldIn(page, "dma49_enable_value")).toBeFocused();
  await expect(neighbor).toBeHidden();
  await expect(overview).toBeHidden();
  await button(page, "Back to registers").click();
  await expect(register).toBeFocused();
  await expect(neighbor).toBeInViewport();
  await expect(overview).toBeVisible();
  await expect.poll(top).toBe(before);
});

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
  for (const action of [back, next]) {
    await action.click();
    await expect(mode).toBeFocused();
    await expect(mode).toHaveValue("9bad");
    await expect(mode).toHaveAttribute("aria-invalid", "true");
  }
  await mode.fill("speed");
  await page.keyboard.press("Alt+Shift+ArrowDown");
  await expect(mode).toBeFocused();
  await expect(mode).toHaveValue("speed");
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
