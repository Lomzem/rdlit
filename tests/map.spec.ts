import { expect, type Locator, type Page } from "@playwright/test";
import {
  box,
  chip,
  dropFile,
  editor,
  expectFieldRow,
  fieldIn,
  open,
  openRecent,
  registerIn,
  start,
  strip,
  test,
} from "./chip.ts";

const status = "[role=status]";

/** Goes to a register near the end, so that the map is scrolled. */
async function goToEnable(page: Page) {
  await registerIn(page, "DMA0_CTRL").focus();
  await page.keyboard.press("End");
  await expect(registerIn(page, "DMA49_LIMIT")).toBeFocused();
  for (let row = 0; row < 3; row += 1) await page.keyboard.press("ArrowUp");
  const register = registerIn(page, "DMA49_ENABLE");
  await expect(register).toBeFocused();
  return register;
}

test("a file opens as a map, and nothing of it leaves the page", async ({ page, baseURL }) => {
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET" || !request.url().startsWith(String(baseURL))) {
      sent.push(request.url());
    }
  });
  await open(page, chip(40));

  const control = registerIn(page, "DMA0_CTRL");
  await expect(control).toHaveAccessibleName(/0x2021_0000, .*mode \[3:1\]/u);
  await control.press("Enter");
  await expectFieldRow(page, "mode", { bits: "3:1", sw: "rw", hw: "r", reset: "0x2" });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("table")).toHaveCount(0);
  await expect(control).toBeFocused();
  expect(sent).toEqual([]);
});

test("the arrows go from register to register, also in a map with many rows", async ({ page }) => {
  await open(page, chip(5000));
  await registerIn(page, "DMA0_CTRL").focus();
  await page.keyboard.press("ArrowDown");
  await expect(registerIn(page, "DMA0_STATUS")).toBeFocused();
  await page.keyboard.press("End");
  await expect(registerIn(page, "DMA624_LIMIT")).toBeFocused();
  await expect(registerIn(page, "DMA624_LIMIT")).toBeInViewport();
  expect(await page.locator("[data-node]").count()).toBeLessThan(60);
});

/** The view, and the rows in the order of the page. */
function placesIn(page: Page) {
  return page.locator("#registers").evaluate((viewport) => {
    const { top, bottom } = viewport.getBoundingClientRect();
    const rows = [...viewport.querySelectorAll("[data-node]")].map((row) => {
      const bounds = row.getBoundingClientRect();
      return {
        node: Number(row.getAttribute("data-node")),
        top: bounds.top,
        bottom: bounds.bottom,
      };
    });
    return { top, bottom, rows };
  });
}

function scrollTop(page: Page) {
  return page.locator("#registers").evaluate((viewport) => viewport.scrollTop);
}

async function afterPageDown(page: Page, key: string) {
  const before = await scrollTop(page);
  await page.keyboard.press("PageDown");
  await page.waitForFunction((position) => {
    const view = document.getElementById("registers");
    return view && view.scrollTop > position + view.clientHeight / 4;
  }, before);
  await page.keyboard.press(key);
}

function pageDownThenHome(row: Element) {
  const press = (key: string) =>
    row.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  press("PageDown");
  const bottom = row.getBoundingClientRect().bottom;
  press("Home");
  return bottom;
}

async function waitForMapScroll(page: Page) {
  await page.locator("#registers").evaluate(async (view) => {
    let previous;
    do {
      previous = view.scrollTop;
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
    } while (view.scrollTop !== previous);
  });
}

async function addAfterPageDown(page: Page, first: Locator) {
  await afterPageDown(page, "n");
  await waitForMapScroll(page);
  const form = page.getByRole("form", { name: "Add register" });
  const name = form.getByRole("textbox", { name: "New register name" });
  await expect(name).toBeFocused();
  await expect(form).toBeInViewport({ ratio: 1 });
  await expect(first).toBeInViewport({ ratio: 1 });
  await expect(page.locator("#registers").getByRole("heading").first()).toBeInViewport({
    ratio: 1,
  });

  await page.mouse.move(700, 500);
  await page.mouse.wheel(0, 600);
  await expect(form).not.toBeInViewport();
  await expect(name).toBeFocused();
}

test("PageDown keeps one row of overlap above the strip on a short phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await open(page, chip(40));
  const first = registerIn(page, "DMA0_CTRL");
  await first.focus();
  const rowHeight = await first.evaluate((row) => row.getBoundingClientRect().height);
  const bottom = await strip(page).evaluate((foot) => foot.getBoundingClientRect().top);
  const visible = bottom - (await placesIn(page)).top;
  await page.keyboard.press("PageDown");
  await expect.poll(() => scrollTop(page)).toBeGreaterThanOrEqual(rowHeight);
  expect(visible - (await scrollTop(page))).toBeGreaterThanOrEqual(rowHeight);
  await page.keyboard.press("PageUp");
  await expect.poll(() => scrollTop(page)).toBe(0);
});

test("PageDown keeps the focused branch and Home brings it back", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const registers = Array.from(
    { length: 40 },
    (_, i) => `reg { field { sw = rw; } value[8]; } R${i};`,
  ).join("\n");
  await open(page, `addrmap top { regfile { ${registers} } channel[8]; };`);
  const branch = page.getByRole("button", { name: /channel \[0\]/u });
  await registerIn(page, "R0").focus();
  await branch.focus();
  for (let turn = 0; turn < 3; turn += 1) {
    const before = await scrollTop(page);
    await page.keyboard.press("PageDown");
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(before);
    await expect(branch).toBeFocused();
  }
  await expect(branch).not.toBeInViewport();
  await page.keyboard.press("Home");
  await expect(branch).toBeFocused();
  await expect(branch).toBeInViewport({ ratio: 1 });
});

const fields = Array.from({ length: 24 }, (_, i) => `field { sw = rw; } f${i}[${i}:${i}];`);
const MANY = chip(40).replace("addrmap chip {", `addrmap chip { reg { ${fields.join(" ")} } MANY;`);

test("PageDown scrolls the whole register and the last field clears the reset strip", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, MANY);
  await registerIn(page, "MANY").press("Enter");
  const table = page.getByRole("table", { name: "Fields" });
  const last = fieldIn(page, "f0");
  const actions = page.getByRole("button", { name: "Properties", exact: true });
  await expect(actions).toBeInViewport({ ratio: 1 });
  await expect(fieldIn(page, "f23")).toBeInViewport({ ratio: 1 });
  await expect(last).not.toBeInViewport();
  const tableBottom = await table.evaluate((el) => el.getBoundingClientRect().bottom);
  expect(await last.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
    tableBottom,
  );

  await fieldIn(page, "f23").focus();
  await page.getByRole("button", { name: "f23 bit range" }).press("PageDown");
  await expect(box(page, "Register name")).not.toBeInViewport();
  await page.mouse.move(700, 500);
  await page.mouse.wheel(0, 3000);
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(strip(page)).toBeInViewport({ ratio: 1 });
  const top = await strip(page).evaluate((el) => el.getBoundingClientRect().top);
  expect(await last.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(top);
  await last.click();
  await expect(last).toBeFocused();
  await expect(strip(page)).toContainText("Mask 0x00000001");
  await page.mouse.wheel(0, -3000);
  await expect(actions).toBeInViewport({ ratio: 1 });
  expect(await actions.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
    await strip(page).evaluate((el) => el.getBoundingClientRect().top),
  );
});

test.describe("the focus stays on a register that leaves the view at the top", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("by PageDown", async ({ page }) => {
    await open(page, chip(400));
    const first = registerIn(page, "DMA0_CTRL");
    await first.focus();
    const viewport = page.locator("#registers");
    const height = await viewport.evaluate((view) => view.clientHeight);
    for (let press = 1; press <= 4; press += 1) {
      await page.keyboard.press("PageDown");
      await expect.poll(() => scrollTop(page)).toBeGreaterThan(press * height * 0.8);
      await expect(first).toBeFocused();
    }

    const { top, bottom, rows } = await placesIn(page);
    const [kept, ...shown] = rows;
    expect(kept?.node).toBe(0);
    expect(kept?.bottom).toBeLessThan(top);
    expect(shown.at(0)?.top).toBeLessThanOrEqual(top);
    expect(shown.at(-1)?.bottom).toBeGreaterThanOrEqual(bottom);
    for (const [index, row] of shown.slice(1).entries()) {
      expect(row.node).toBe((shown[index]?.node ?? 0) + 1);
      expect(row.top).toBeCloseTo(shown[index]?.bottom ?? 0, 0);
    }

    await addAfterPageDown(page, first);
  });

  test.describe("on a high-density display", () => {
    test.use({ deviceScaleFactor: 2 });

    test("by PageDown", async ({ page }) => {
      await open(page, chip(400));
      const first = registerIn(page, "DMA0_CTRL");
      await first.focus();
      await addAfterPageDown(page, first);
    });

    test("Escape returns from a scrolled field to the register and then the map", async ({
      page,
    }) => {
      await open(page, MANY);
      const first = registerIn(page, "MANY");
      await first.press("Enter");
      await fieldIn(page, "f23").focus();
      const control = page.getByRole("button", { name: "f23 bit range" });
      await control.press("PageDown");
      await expect(control).not.toBeInViewport();
      await expect(control).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(first).toBeFocused();
      await expect(first).toBeInViewport({ ratio: 1 });
      await expect(box(page, "Register name")).toHaveValue("MANY");
      await page.keyboard.press("Escape");
      await expect(page.getByRole("table")).toHaveCount(0);
      await expect(first).toBeFocused();
      await addAfterPageDown(page, first);
    });

    test("Home and Enter bring the register back after PageDown", async ({ page }) => {
      await open(page, chip(400));
      const first = registerIn(page, "DMA0_CTRL");
      await first.focus();
      await afterPageDown(page, "Home");
      await waitForMapScroll(page);
      await expect(first).toBeFocused();
      await expect(first).toBeInViewport({ ratio: 1 });
      await afterPageDown(page, "Enter");
      await opened(page, "DMA0_CTRL");
      await expect(first).toBeFocused();
      await expect(first).toBeInViewport({ ratio: 1 });
      await expect(registerIn(page, "DMA0_STATUS")).toHaveCount(0);
    });

    test("Home reveals the first register before PageDown delivers its scroll event", async ({
      page,
    }) => {
      await open(page, chip(40));
      const first = registerIn(page, "DMA0_CTRL");
      await first.focus();
      const bottomAfterPageDown = await first.evaluate(pageDownThenHome);
      expect(bottomAfterPageDown).toBeLessThan(0);
      await waitForMapScroll(page);
      await expect(first).toBeFocused();
      await expect(first).toBeInViewport({ ratio: 1 });
    });
  });

  test("by the wheel after returning from the register", async ({ page }) => {
    await open(page, chip(400));
    const mask = registerIn(page, "DMA0_MASK");
    await mask.getByText("DMA0_MASK", { exact: true }).click();
    await opened(page, "DMA0_MASK");
    await page.getByRole("button", { name: "Back to registers" }).click();
    await expect(mask).toBeFocused();
    await page.mouse.move(700, 500);
    for (let turn = 1; turn <= 9; turn += 1) {
      await page.mouse.wheel(0, 120);
      await expect.poll(() => scrollTop(page)).toBeGreaterThanOrEqual(turn * 120 - 1);
    }
    await page.mouse.wheel(0, 1500);
    await expect.poll(() => scrollTop(page)).toBeGreaterThan(2000);
    await expect(mask).toBeFocused();
  });
});

test("Find opens the best hit at its field, and Escape goes back to the place before", async ({
  page,
}) => {
  await page.clock.install({ time: 0 });
  await open(page, chip(400));
  const first = await goToEnable(page);
  const place = await first.boundingBox();

  await page.keyboard.press("/");
  await page.keyboard.type("dma40 timer value");
  await expect(page.getByRole("button", { name: /^DMA/u })).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(first).toBeFocused();
  expect(await first.boundingBox()).toEqual(place);

  await page.keyboard.press("/");
  await page.clock.pauseAt(60_000);
  await page.keyboard.type("DMA0_CTRL");
  await page.keyboard.press("Escape");
  await page.clock.resume();
  await expect(page.getByRole("textbox", { name: "Find" })).toHaveValue("");
  await expect(first).toBeFocused();
  expect(await first.boundingBox()).toEqual(place);

  await page.keyboard.press("/");
  await page.keyboard.type("timer_value");
  await page.keyboard.press("Enter");
  await expect(fieldIn(page, "dma0_timer_value")).toBeFocused();
  await expect(page.getByRole("row", { name: /timer_value/u })).toHaveAttribute(
    "aria-current",
    "true",
  );
});

for (const [query, register] of [
  ["DMA1_TIMER.mode", "DMA1_TIMER"],
  ["DMA0_MASK mode", "DMA0_MASK"],
] as const) {
  test(`Find opens and focuses the mode field for ${query}`, async ({ page }) => {
    await page.clock.install({ time: 0 });
    await open(page, chip(16));
    await page.keyboard.press("/");
    await expect(page.getByRole("textbox", { name: "Find" })).toBeFocused();
    await page.clock.pauseAt(60_000);
    await page.keyboard.type(query);
    await page.keyboard.press("Enter");
    await page.clock.resume();
    await opened(page, register);
    await expect(fieldIn(page, "mode")).toBeFocused();
    const row = await expectFieldRow(page, "mode", {
      bits: "3:1",
      sw: "rw",
      hw: "r",
      reset: "0x2",
    });
    await expect(row).toHaveAttribute("aria-current", "true");
  });
}

test("the source and the map show the same register, and closing the source gives the place back", async ({
  page,
}) => {
  await open(page, chip(400));
  const first = await goToEnable(page);
  const place = await first.boundingBox();

  await page.keyboard.press("Control+e");
  await expect(editor(page)).toBeFocused();
  await expect(editor(page)).toContainText("DMA49_ENABLE");
  await editor(page).getByText("dma49_timer_value").click();
  await expect(registerIn(page, "DMA49_TIMER")).toHaveClass(/selected/u);

  await registerIn(page, "DMA49_COUNT").click();
  await expect(editor(page)).toContainText("DMA49_COUNT");
  // The first one leaves the field, and the second one the source.
  await page.keyboard.press("Escape");
  await expect(registerIn(page, "DMA49_COUNT")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(editor(page)).toHaveCount(0);
  await expect(first).toBeFocused();
  expect(await first.boundingBox()).toEqual(place);
});

test("on a short phone the error strip covers the full width of field properties", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await open(
    page,
    "addrmap top { reg { field { sw = rw; hw = r; } value; } GOOD; reg {} EMPTY_REG; };",
  );
  await registerIn(page, "GOOD").press("Enter");
  await page.getByRole("button", { name: "Properties", exact: true }).click();
  const notice = page.locator(".strip", { has: page.getByRole("status") });
  await expect(notice).toContainText("EMPTY_REG");
  const write = page.getByRole("combobox", { name: "On write" });
  const right = await write.evaluate((control) => control.getBoundingClientRect().right);
  const end = await notice.evaluate((bar) => bar.getBoundingClientRect().right);
  expect(end).toBeGreaterThanOrEqual(right);
});

test("an error keeps the last good map, and its repair, undo and redo work by key", async ({
  page,
}) => {
  await open(page, chip(40));
  await registerIn(page, "DMA0_STATUS").focus();
  await page.keyboard.press("Control+e");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("field { sw = rw; } extra[4:4] = 0x0");

  const notice = page.locator(status).filter({ hasText: "Missing ;" });
  await expect(notice).toContainText("DMA0_STATUS");
  await expect(registerIn(page, "DMA0_STATUS")).not.toHaveAccessibleName(/extra/u);
  await expect(registerIn(page, "DMA0_LIMIT")).toHaveCount(1);

  await page.keyboard.press("Control+.");
  await expect(registerIn(page, "DMA0_STATUS")).toHaveAccessibleName(/extra \[4\]/u);
  await expect(notice).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(notice).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.press("F8");
  await expect(editor(page)).toBeFocused();
  await page.keyboard.press("Control+Shift+z");
  await expect(registerIn(page, "DMA0_STATUS")).toHaveAccessibleName(/extra \[4\]/u);
});

test("each element of an array of register files has its registers and its bytes", async ({
  page,
}) => {
  const register = "reg { field { sw = rw; } value[8]; }";
  await open(
    page,
    `addrmap top { regfile { ${register} CTRL; ${register} DATA; } channel[8] @ 0x100 += 0x20; };`,
  );
  await expect(registerIn(page, "DATA")).toHaveAccessibleName(/0x0000_0104/u);
  const others = page.getByRole("button", { name: /channel \[1…7\]/u });
  await others.press("Enter");
  await expect(registerIn(page, "DATA")).toHaveAccessibleName(/0x0000_0124/u);
  await expect(page.getByRole("button", { name: /channel \[1\]/u })).toBeFocused();
  await expect(page.getByText("0x0000_0120 – 0x0000_013F")).toBeVisible();
});

test("a new file starts on the map and keeps the source open while typing", async ({ page }) => {
  await start(page);
  await page.getByRole("button", { name: "New" }).click();
  await page.getByRole("button", { name: "Full source", pressed: false }).click();
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type("addrmap top { reg { field { sw = rw; } on[1]; } FIRST; };");
  await expect(registerIn(page, "FIRST")).toBeVisible();
  await expect(editor(page)).toBeFocused();
});

for (const { way, paste } of [
  { way: "a key", paste: (page: Page) => page.keyboard.press("Control+v") },
  {
    way: "the button",
    paste: (page: Page) => page.getByRole("button", { name: "Paste…" }).click(),
  },
]) {
  test(`text pasted on the start screen with ${way} opens`, async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await start(page);
    await page.evaluate((text) => navigator.clipboard.writeText(text), chip(3));
    await paste(page);
    await expect(registerIn(page, "DMA0_STATUS")).toBeVisible();
    await expect(editor(page)).toHaveCount(0);
    await page.keyboard.press("Control+z");
    await expect(page.getByRole("button", { name: "+ Register", exact: true })).toBeVisible();
    await expect(editor(page)).toHaveCount(0);
  });
}

for (const denied of [true, false]) {
  test(`a ${denied ? "denied" : "blank"} clipboard leaves the source ready for manual paste`, async ({
    page,
  }) => {
    await start(page);
    await page.evaluate((refuse) => {
      navigator.clipboard.readText = () =>
        refuse
          ? Promise.reject(new DOMException("Denied", "NotAllowedError"))
          : Promise.resolve(" \t\n");
    }, denied);
    await page.getByRole("button", { name: "Paste…" }).click();
    await expect(editor(page)).toBeFocused();
    await page.keyboard.insertText(chip(1));
    await expect(registerIn(page, "DMA0_CTRL")).toBeVisible();
    await expect(editor(page)).toBeFocused();
  });
}

test("a map that is late moves nothing, and the selection and the edit are right", async ({
  page,
}) => {
  await open(page, chip(40));
  await registerIn(page, "DMA0_STATUS").focus();
  await page.keyboard.press("Control+e");
  const [worker] = page.workers();
  void worker?.evaluate(() => {
    const end = Date.now() + 3000;
    while (Date.now() < end);
  });
  const below = registerIn(page, "DMA1_CTRL");
  const place = await below.boundingBox();
  await page.keyboard.type("// one\n// two\n");

  await expect(page.getByRole("status", { name: "Reading" })).toBeVisible();
  expect(await below.boundingBox()).toEqual(place);
  await below.click();
  await opened(page, "DMA1_CTRL");
  await expect(editor(page)).toContainText("DMA1_CTRL");
  await editor(page).getByText("dma1_ctrl_value").click();
  await page.keyboard.press("Home");
  await page.keyboard.type("// three\n");

  await expect(page.getByRole("status", { name: "Reading" })).toHaveCount(0);
  await opened(page, "DMA1_CTRL");
  await expect(fieldIn(page, "dma1_ctrl_value")).toBeVisible();
});

/** Playwright shows all pages at once. */
function setHidden(page: Page, hidden: boolean) {
  return page.evaluate((isHidden) => {
    Object.defineProperty(document, "hidden", { value: isHidden, configurable: true });
    document.dispatchEvent(new Event("visibilitychange"));
  }, hidden);
}

test("a tab that reads along takes no typing until the other one closes", async ({
  page: writer,
  context,
}) => {
  await open(writer, chip(3));
  const page = await context.newPage();
  await openRecent(page);
  await registerIn(page, "DMA0_CTRL").focus();
  await page.keyboard.press("Control+e");
  await expect(editor(page)).toBeFocused();
  const text = await editor(page).innerText();
  const place = page.getByRole("region", { name: "Source" }).locator(".place");
  await page.keyboard.press("Home");
  await expect(place).toHaveText("2:1");

  await page.keyboard.type("typed");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Delete");
  expect(await editor(page).innerText()).toBe(text);
  await page.keyboard.press("ArrowDown");
  await expect(place).toHaveText("3:1");

  await writer.keyboard.press("Control+e");
  await writer.keyboard.type("// theirs\n");
  await expect(editor(page)).toContainText("// theirs");
  await expect(place).toHaveText("4:1");

  await setHidden(page, true);
  await writer.close();
  await page.waitForTimeout(1500);
  const undo = page.getByRole("button", { name: "Undo" });
  await expect(undo).toBeDisabled();
  await setHidden(page, false);
  await expect(undo).toBeEnabled();
  await page.keyboard.type("// mine\n");
  await expect(editor(page)).toContainText("// mine");
});

test("a tab that reads along shows the values of a register, but changes none", async ({
  page: writer,
  context,
}) => {
  await open(writer, chip(3));
  const page = await context.newPage();
  await openRecent(page);
  await registerIn(page, "DMA0_CTRL").click();
  const values = page.locator("[data-register-editor] :is(input, select)");
  await expect(values.first()).toBeVisible();
  for (const value of await values.all()) await expect(value).not.toBeEditable();
  await expect(page.getByRole("button", { name: /Field|Move|Register/u })).toHaveCount(0);
  await page.keyboard.press("Delete");
  await page.keyboard.press("n");
  await expect(page.getByRole("group", { name: "Command" })).toHaveCount(0);
});

test("a tab in view writes as soon as the other one closes", async ({ page: writer, context }) => {
  await open(writer, chip(3));
  await writer.keyboard.press("Control+e");
  await writer.keyboard.type("// theirs\n");
  const page = await context.newPage();
  await openRecent(page);
  const undo = page.getByRole("button", { name: "Undo" });
  await expect(undo).toBeDisabled();
  await writer.close();
  await expect(undo).toBeEnabled();
});

test("each tab has its own document again after a reload, with its edits and its undo steps", async ({
  page,
  context,
}) => {
  const other = await context.newPage();
  await start(other);
  await start(page);
  for (const [tab, name] of [
    [page, "FIRST"],
    [other, "SECOND"],
  ] as const) {
    await tab.bringToFront();
    await tab.getByRole("button", { name: "New" }).click();
    await tab.getByRole("button", { name: "Full source", pressed: false }).click();
    await expect(editor(tab)).toBeFocused();
    await tab.keyboard.type(`addrmap top { reg { field { sw = rw; } on[1]; } ${name}; };`);
    await expect(registerIn(tab, name)).toBeVisible();
  }
  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.type());
    void dialog.accept();
  });
  await page.reload();
  await expect(registerIn(page, "FIRST")).toBeVisible();
  expect(asked).toEqual([]);
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(registerIn(page, "FIRST")).toHaveCount(0);
  await other.reload();
  await expect(registerIn(other, "SECOND")).toBeVisible();
});

test("a file that is not UTF-8 leaves the open one alone", async ({ page }) => {
  await open(page, chip(3));
  await dropFile(page, Buffer.from([0xff, 0xfe, 0x00]));
  await registerIn(page, "DMA0_CTRL").press("Enter");
  await opened(page, "DMA0_CTRL");
});

test("a crash of the Worker costs the user nothing", async ({ page }) => {
  await open(page, chip(40));
  await registerIn(page, "DMA0_STATUS").focus();
  await page.keyboard.press("Control+e");
  await page.workers()[0]?.evaluate(() => {
    setTimeout(() => {
      throw new Error("test");
    });
  });
  await expect.poll(() => page.workers().length).toBe(1);
  await page.keyboard.type("reg { field { sw = rw; } on[1]; } ADDED @ 0x20200000;\n");
  await expect(registerIn(page, "ADDED")).toBeVisible();
});

test("a Worker that breaks at each text stops, and Retry starts it again", async ({ page }) => {
  let isBroken = true;
  let broken = 0;
  await page.route("**/_app/immutable/workers/*", (route) => {
    if (!isBroken) return route.continue();
    broken += 1;
    return route.fulfill({ contentType: "text/javascript", body: "null.x" });
  });
  await start(page);
  await page.getByRole("button", { name: "New" }).click();
  await page.getByRole("button", { name: "Full source", pressed: false }).click();
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type("addrmap top { reg { field { sw = rw; } on[1]; } FIRST; };");
  const retry = page.getByRole("button", { name: "Retry" });
  await expect(retry).toBeVisible();
  const before = broken;
  // The document stores itself again, which changes nothing in its text.
  await page.evaluate(() => indexedDB.deleteDatabase("rdlit"));
  await page.waitForTimeout(500);
  expect(broken).toBe(before);
  isBroken = false;
  await retry.click();
  await expect(registerIn(page, "FIRST")).toBeVisible();
});

test("in a low window, the selected register stays above its source", async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 450 });
  await open(page, chip(40));
  await registerIn(page, "DMA0_CTRL").focus();
  await page.keyboard.press("Control+e");
  await expect(editor(page)).toBeFocused();
  await expect(registerIn(page, "DMA0_CTRL")).toBeInViewport({ ratio: 1 });
});

test("on a phone, the source opens below the selected register", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, chip(40));
  await registerIn(page, "DMA0_MASK").click();
  await expect(page.getByRole("table")).toBeVisible();
  await page.getByRole("button", { name: "Full source" }).click();
  await expect(editor(page)).toContainText("DMA0_MASK");
  await expect(registerIn(page, "DMA0_MASK")).toBeInViewport();
  await page.getByRole("button", { name: "Map", exact: true }).click();
  await expect(page.getByRole("table")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
});

/** People hold the button for a moment, so nothing may move between the press and the release. */
async function clickSlowly(page: Page, target: Locator) {
  await target.hover();
  await page.mouse.down();
  await page.waitForTimeout(120);
  await page.mouse.up();
}

function opened(page: Page, name: string) {
  return expect(box(page, "Register name")).toHaveValue(name);
}

test.describe("one click opens the register under the pointer", () => {
  test("after returning to the map, at a field and near the bottom where the strip appears", async ({
    page,
  }) => {
    await open(page, chip(40));
    await clickSlowly(page, registerIn(page, "DMA0_CTRL"));
    await opened(page, "DMA0_CTRL");
    await page.getByRole("button", { name: "Back to registers" }).click();
    await clickSlowly(page, registerIn(page, "DMA0_CLEAR"));
    await opened(page, "DMA0_CLEAR");
    await page.getByRole("button", { name: "Back to registers" }).click();
    await clickSlowly(page, registerIn(page, "DMA0_TIMER").locator("[data-field]").first());
    await opened(page, "DMA0_TIMER");
    await expect(fieldIn(page, "dma0_timer_value")).toBeFocused();

    await page.reload();
    await open(page, chip(40));
    const bottom = await page
      .locator("#registers")
      .evaluate((el) => el.getBoundingClientRect().bottom);
    await page.mouse.move(300, bottom - 12);
    const target = page.locator("[data-node]:hover button[aria-label^=DMA]");
    const label = await target.getAttribute("aria-label");
    if (!label) throw new Error("No register under the pointer");
    await page.mouse.down();
    await page.waitForTimeout(120);
    await page.mouse.up();
    await opened(page, label.slice(0, label.indexOf(",")));
  });

  test("beside the source", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, chip(40));
    await clickSlowly(page, registerIn(page, "DMA0_CTRL"));
    await page.keyboard.press("Control+e");
    await expect(editor(page)).toBeFocused();
    await page.getByRole("button", { name: "Back to registers" }).click();
    await clickSlowly(page, registerIn(page, "DMA0_CLEAR"));
    await opened(page, "DMA0_CLEAR");
    await page.getByRole("button", { name: "Back to registers" }).click();
    await clickSlowly(page, registerIn(page, "DMA1_CTRL"));
    await opened(page, "DMA1_CTRL");
    await expect(editor(page)).toContainText("DMA1_CTRL");
  });

  test("by a tap on a phone", async ({ browser, baseURL }) => {
    const context = await browser.newContext({
      hasTouch: true,
      isMobile: true,
      viewport: { width: 390, height: 844 },
      ...(baseURL !== undefined && { baseURL }),
    });
    const page = await context.newPage();
    await open(page, chip(40));
    for (const name of ["DMA0_CTRL", "DMA0_STATUS", "DMA0_MASK"]) {
      await registerIn(page, name).tap();
      await opened(page, name);
      await page.getByRole("button", { name: "Back to registers" }).tap();
      await expect(registerIn(page, name)).toBeInViewport({ ratio: 1 });
    }
    await context.close();
  });

  test("while a run of register files has the focus", async ({ page }) => {
    const register = "reg { field { sw = rw; } value[8]; }";
    const files = Array.from({ length: 30 }, (_, index) => `${register} R${index};`).join(" ");
    await open(page, `addrmap top { regfile { ${register} A; } channel[8]; ${files} };`);
    await clickSlowly(page, page.getByRole("button", { name: /channel \[1…7\]/u }));
    await expect(page.getByRole("button", { name: /channel \[1\]/u })).toBeVisible();
    await clickSlowly(page, registerIn(page, "R3"));
    await opened(page, "R3");
  });
});

for (const [width, height, source] of [
  [320, 568, false],
  [390, 844, false],
  [1440, 900, false],
  [1440, 900, true],
] as const) {
  test(`register commands span the editor at ${width}px${source ? " beside the source" : ""}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await open(page, chip(3));
    if (source) await page.keyboard.press("Control+e");
    await registerIn(page, "DMA0_CTRL").click();
    const table = page.getByRole("table", { name: "Fields" });
    const command = page.getByRole("group", { name: "Command", exact: true });
    for (const action of [/^Move to address/u, /^Delete/u]) {
      await page.getByRole("button", { name: "More", exact: true }).click();
      await page.getByRole("menuitem", { name: action }).click();
      await expect(command).toBeInViewport({ ratio: 1 });
      const tableBounds = await table.evaluate((el) => el.getBoundingClientRect());
      const footer = await command.evaluate((el) => el.getBoundingClientRect());
      expect(footer.left).toBeCloseTo(tableBounds.left, 0);
      expect(footer.right).toBeCloseTo(tableBounds.right, 0);
      await command.getByRole("button", { name: "Cancel" }).click();
      await expect(command).toHaveCount(0);
    }
  });
}
