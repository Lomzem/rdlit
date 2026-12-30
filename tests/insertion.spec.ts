import { expect, type Locator, type Page } from "@playwright/test";
import { box, chip, choose, editor, fileIn, open, registerIn, start, strip, test } from "./chip.ts";

function addButton(page: Page) {
  return page.getByRole("button", { name: "+ Register", exact: true });
}

function form(page: Page) {
  return page.getByRole("form", { name: "Add register" });
}

function edges(element: Locator) {
  return element.evaluate((el) => {
    const { left, top, right, bottom } = el.getBoundingClientRect();
    return { left, top, right, bottom };
  });
}

async function expectBetween(page: Page, before: Locator, after: Locator) {
  await expect(async () => {
    const [above, insert, below] = await Promise.all([
      edges(before),
      edges(form(page)),
      edges(after),
    ]);
    expect(insert.top - above.bottom).toBeGreaterThanOrEqual(-1);
    expect(insert.top - above.bottom).toBeLessThanOrEqual(16);
    expect(below.top).toBeGreaterThanOrEqual(insert.bottom - 1);
  }).toPass({ timeout: 3000 });
}

async function checkAxisPlacement(page: Page, trigger: Locator, phone: boolean, height: number) {
  const viewport = page.locator("#registers");
  const position = () => viewport.evaluate((el) => el.scrollTop);
  const triggerBottom = (await edges(trigger)).bottom;
  if (phone) {
    await expect(page.getByRole("button", { name: /^Select DMA/u })).toHaveCount(0);
    await trigger.tap();
  } else await trigger.click();
  const add = form(page);
  const name = box(page, "New register name");
  async function checkGap() {
    expect((await edges(trigger)).bottom).toBe(triggerBottom);
    const gap = (await edges(add)).top - triggerBottom;
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThanOrEqual(16);
  }
  await expect(name).toBeFocused();
  await expect(add).toBeInViewport({ ratio: 1 });
  if (phone)
    await expect.poll(async () => (await edges(add)).bottom).toBeLessThanOrEqual(height / 2 + 1);
  await checkGap();
  expect(await position()).toBe(0);
  await name.press("Escape");
  await expect(trigger).toBeFocused();
  expect(await position()).toBe(0);
  await viewport.evaluate((el) => el.scrollTo(0, 1560));
  await trigger.click();
  await expect(name).toBeFocused();
  await checkGap();
  expect(await position()).toBe(1560);
  await add.getByRole("button", { name: "Cancel" }).click();
  await expect(trigger).toBeFocused();
  expect(await position()).toBe(1560);
  await trigger.click();
}

for (const width of [320, 390, 820, 1440]) {
  test.describe(`at ${width}px`, () => {
    const phone = width < 720;
    const height = width === 320 ? 568 : 844;
    test.use({ viewport: { width, height }, hasTouch: phone });

    test("New puts the form at the first button, and Enter makes one undo step", async ({
      page,
    }) => {
      await start(page);
      const create = page.getByRole("button", { name: "New", exact: true });
      if (phone) expect((await create.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      await create.click();
      const trigger = addButton(page);
      await expect(trigger).toBeVisible();
      await expect(editor(page)).toHaveCount(0);
      const startAt = await edges(trigger);
      expect(startAt.top).toBeLessThanOrEqual(130);
      await trigger.click();
      const add = form(page);
      await expect(add).toBeInViewport({ ratio: 1 });
      expect(Math.abs((await edges(add)).top - startAt.top)).toBeLessThanOrEqual(16);
      await expect(trigger).toHaveCount(0);
      await expect(strip(page)).toHaveCount(0);
      const name = box(page, "New register name");
      await expect(name).toBeFocused();
      await expect(name).toHaveValue("REG_0");
      await expect(box(page, "New address")).toHaveValue("0x0000_0000");
      const address = await edges(box(page, "New address"));
      const submit = await edges(add.getByRole("button", { name: "Add", exact: true }));
      if (phone) expect(submit.top - address.bottom).toBeLessThanOrEqual(16);
      else expect(submit.left - address.right).toBeLessThanOrEqual(16);
      await page.keyboard.press("Escape");
      await expect(trigger).toBeFocused();
      await trigger.click();
      await page.keyboard.type("CONTROL");
      await page.keyboard.press("Enter");
      await expect(registerIn(page, "CONTROL")).toHaveAttribute("aria-expanded", "true");
      await expect(page.getByRole("table", { name: "Fields" })).toBeVisible();
      await expect(page.getByRole("button", { name: "+ Field" })).toBeInViewport();
      await expect(editor(page)).toHaveCount(0);
      await page.keyboard.press("Control+z");
      await expect(registerIn(page, "CONTROL")).toHaveCount(0);
      await expect(trigger).toBeInViewport();
      await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeDisabled();
      await expect(editor(page)).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    });

    test("the persistent button brings a long map draft into view and keeps it through scrolling", async ({
      page,
    }) => {
      await open(page, chip(160));
      const trigger = addButton(page);
      await expect(trigger).toBeInViewport({ ratio: 1 });
      const viewport = page.locator("#registers");
      const add = form(page);
      const name = box(page, "New register name");
      await checkAxisPlacement(page, trigger, phone, height);
      await page.keyboard.type("DRAFT");
      await viewport.evaluate((el) => el.scrollTo(0, 0));
      await expect(registerIn(page, "DMA0_CTRL")).toBeInViewport();
      await expect(name).toBeFocused();
      await expect(name).toHaveValue("DRAFT");
      await page.setViewportSize({ width: phone ? 900 : 390, height: 740 });
      await expect(add).toBeInViewport({ ratio: 1 });
      await expect(name).toHaveValue("DRAFT");
      await add.getByRole("button", { name: "Cancel" }).click();
      await expect(trigger).toBeFocused();
      await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeDisabled();
    });

    test("the draft follows an open register even when validation changes its height", async ({
      page,
    }) => {
      await open(page, chip(4));
      const anchor = registerIn(page, "DMA0_CTRL");
      await anchor.press("Enter");
      await expect(page.getByRole("table")).toBeVisible();
      await page.keyboard.press("n");
      const after = registerIn(page, "DMA0_STATUS");
      await expectBetween(page, anchor, after);
      const addr = box(page, "New address");
      await addr.fill("20210000");
      await addr.press("Enter");
      await expect(addr).toBeFocused();
      await expect(addr).toHaveAttribute("aria-invalid", "true");
      await expect(addr).toHaveAccessibleDescription(/In use by DMA0_CTRL/u);
      await expect(form(page)).toBeInViewport({ ratio: 1 });
      await expectBetween(page, anchor, after);
      await page.keyboard.press("Escape");
      await expect(anchor).toBeFocused();
      await expect(anchor).toHaveAttribute("aria-expanded", "true");
    });
  });
}

for (const width of [390, 1440]) {
  test(`at ${width}px, Changes preserves the draft and Escape restores the map`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await open(page, chip(160));
    const viewport = page.locator("#registers");
    const changes = page.getByRole("button", { name: "Changes", exact: true });
    const name = box(page, "New register name");
    const first = registerIn(page, "DMA0_CTRL");
    for (const selected of [false, true]) {
      if (selected) {
        await first.press("Enter");
        await page.getByRole("button", { name: "Back to registers" }).click();
        await expect(first).toBeFocused();
      }
      await viewport.evaluate((el) => el.scrollTo(0, 3600));
      if (selected) await choose(page, "+ Register");
      else await addButton(page).click();
      await name.fill("KEEP_ME");
      expect(await viewport.evaluate((el) => el.scrollTop)).toBe(3600);
      await changes.click();
      await changes.click();
      await expect(name).toBeFocused();
      await expect(name).toHaveValue("KEEP_ME");
      await expect(form(page)).toBeInViewport({ ratio: 1 });
      expect(await viewport.evaluate((el) => el.scrollTop)).toBe(3600);
      await page.keyboard.press("Escape");
      await expect(addButton(page)).toBeFocused();
      expect(await viewport.evaluate((el) => el.scrollTop)).toBe(3600);
      await viewport.evaluate((el) => el.scrollTo(0, 0));
    }
    await first.press("Enter");
    await first.press("n");
    await expectBetween(page, first, registerIn(page, "DMA0_STATUS"));
  });
}

for (const width of [390, 900]) {
  test(`at ${width}px, Escape from Source returns to the invalid draft`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await open(page, chip(40));
    await addButton(page).click();
    const name = box(page, "New register name");
    await name.fill("DMA0_CTRL");
    await name.press("Enter");
    await expect(name).toHaveAttribute("aria-invalid", "true");
    if (width === 390) await page.keyboard.press("Control+e");
    else await page.getByRole("button", { name: "Full source" }).click();
    await expect(editor(page)).toBeFocused();
    await expect(form(page)).toBeHidden();
    await expect(strip(page)).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(name).toBeFocused();
    await expect(name).toHaveValue("DMA0_CTRL");
    await expect(form(page).getByRole("alert")).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Escape");
    await expect(addButton(page)).toBeFocused();
  });
}

test("canceling + Register from detail restores focus and the place in the map", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, chip(400));
  await registerIn(page, "DMA0_CTRL").press("End");
  const register = registerIn(page, "DMA49_ENABLE");
  await expect(register).toBeInViewport({ ratio: 1 });
  const top = (await edges(register)).top;
  await register.click();
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Commands" }).fill("+ Register");
  await page.keyboard.press("Enter");
  await expect(box(page, "New register name")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(register).toHaveAttribute("aria-expanded", "true");
  await expect(register).toBeFocused();
  await expect(register).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: "Back to registers" }).click();
  await expect(register).toBeFocused();
  await expect.poll(async () => (await edges(register)).top).toBe(top);
});

test("the menu keeps an explicit split and a new register reaches its source", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, chip(2));
  await registerIn(page, "DMA0_CTRL").focus();
  await page.keyboard.press("Control+e");
  await expect(editor(page)).toBeFocused();
  await choose(page, "+ Register");
  await expect(editor(page)).toBeVisible();
  await expect(box(page, "New register name")).toBeFocused();
  await page.keyboard.type("INSERTED");
  await form(page).getByRole("button", { name: "Add", exact: true }).click();
  await expect(registerIn(page, "INSERTED")).toHaveAttribute("aria-expanded", "true");
  await expect(editor(page)).toContainText("INSERTED");
  await expect(fileIn(page)).toHaveAccessibleName(/unsaved/u);
});

test("narrowing a split keeps the add form editable above the keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, chip(60));
  await registerIn(page, "DMA0_CTRL").focus();
  await page.keyboard.press("Control+e");
  await registerIn(page, "DMA0_CTRL").press("n");
  const name = box(page, "New register name");
  await expect(name).toBeFocused();
  await page.keyboard.type("NARROW");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(form(page)).toBeInViewport({ ratio: 1 });
  await expect(name).toBeFocused();
  await expect(name).toHaveValue("NARROW");
  await name.press("Enter");
  await expect(registerIn(page, "NARROW")).toHaveAttribute("aria-expanded", "true");
});

test("an empty filter keeps the register action and returns focus to it", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, chip(4));
  const find = box(page, "Find");
  await find.fill("ABSENT");
  await expect(page.getByText("∅")).toBeVisible();
  const trigger = addButton(page);
  await expect(trigger).toBeInViewport({ ratio: 1 });
  await expect(find).toBeInViewport({ ratio: 1 });
  expect((await edges(find)).bottom).toBeLessThanOrEqual((await edges(trigger)).top);
  await trigger.click();
  await expect(box(page, "New register name")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await expect(find).toHaveValue("ABSENT");
});

test("a filtered map inserts after the current hit and opens the result", async ({ page }) => {
  await open(page, chip(4));
  await box(page, "Find").fill("STATUS");
  await expect(registerIn(page, "DMA0_STATUS")).toHaveAttribute("aria-current", "true");
  await addButton(page).click();
  const insert = form(page);
  await expect(insert).toBeInViewport({ ratio: 1 });
  const gap = (await edges(registerIn(page, "DMA0_STATUS"))).top - (await edges(insert)).bottom;
  expect(gap).toBeGreaterThanOrEqual(0);

  await page.keyboard.type("VISIBLE");
  await page.keyboard.press("Enter");
  await expect(registerIn(page, "VISIBLE")).toHaveAttribute("aria-expanded", "true");
  await expect(box(page, "Find")).toHaveValue("");
});
