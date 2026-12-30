import { expect, test, type Locator, type Page } from "@playwright/test";
import { box, chip, editor, open, registerIn, strip, textOf } from "./chip.ts";

test("typeahead changes access and keeps focus in the select", async ({ page }) => {
  await open(page, chip(3));
  await registerIn(page, "DMA0_CTRL").press("Enter");
  const hardware = page.getByRole("combobox", { name: "start HW" });
  await hardware.press("n");
  await expect(hardware).toBeFocused();
  await expect(hardware).toHaveValue("na");
  await expect(box(page, "New register name")).toHaveCount(0);
  const software = page.getByRole("combobox", { name: "mode SW" });
  await software.press("w");
  await expect(software).toHaveValue("w");
  const read = page.getByRole("combobox", { name: "start SW" });
  await read.press("r");
  await expect(read).toHaveValue("r");
});

function keydown(target: Locator, init: Omit<KeyboardEventInit, "view">) {
  return target.evaluate((element, options) => {
    const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...options });
    return element.dispatchEvent(event);
  }, init);
}

test("native editors keep typing and undo", async ({ page }) => {
  await open(page, chip(3));
  await page.evaluate(() => {
    const area = document.createElement("textarea");
    const editable = document.createElement("div");
    editable.contentEditable = "true";
    document.body.append(area, editable);
  });
  for (const selector of ["textarea", "[contenteditable=true]"]) {
    const control = page.locator(selector);
    await control.focus();
    await page.keyboard.type("n/?");
    await expect(control).toBeFocused();
    if (selector === "textarea") await expect(control).toHaveValue("n/?");
    else await expect(control).toHaveText("n/?");
    await page.keyboard.press("Control+z");
    if (selector === "textarea") await expect(control).toHaveValue("");
    else await expect(control).toHaveText("");
  }
});

test("composition, extra modifiers and autorepeat cannot start a deletion", async ({ page }) => {
  await open(page, chip(3));
  const register = registerIn(page, "DMA0_CTRL");
  await register.focus();
  for (const flags of [
    { isComposing: true },
    { keyCode: 229 },
    { modifierAltGraph: true },
    { shiftKey: true },
    { repeat: true },
  ]) {
    expect(await keydown(register, { key: "Delete", ...flags }), JSON.stringify(flags)).toBe(true);
  }
  await expect(register).toBeFocused();
  await page.keyboard.press("Delete");
  await expect(strip(page)).toContainText("Delete 1 register");
});

test("Decode leaves composing and modified arrows with the input", async ({ page }) => {
  await open(page, chip(1));
  await registerIn(page, "DMA0_CTRL").press("d");
  for (const [label, key] of [
    ["Hex value", "ArrowDown"],
    ["dma0_ctrl_value value", "ArrowUp"],
  ] as const) {
    const input = box(page, label);
    await expect(input).toBeFocused();
    for (const flags of [
      { isComposing: true },
      { keyCode: 229 },
      { modifierAltGraph: true },
      { shiftKey: true },
      { altKey: true },
      { ctrlKey: true },
      { metaKey: true },
    ]) {
      expect(await keydown(input, { key, ...flags }), JSON.stringify(flags)).toBe(true);
      await expect(input).toBeFocused();
    }
    await page.keyboard.press(key);
  }
  await expect(box(page, "Hex value")).toBeFocused();
});

test("holding an arrow continues to move through the map", async ({ page }) => {
  await open(page, chip(3));
  await registerIn(page, "DMA0_CTRL").press("ArrowDown");
  const next = registerIn(page, "DMA0_STATUS");
  await expect(next).toBeFocused();
  await keydown(next, { key: "ArrowDown", repeat: true });
  await expect(registerIn(page, "DMA0_MASK")).toBeFocused();
});

async function draftEnum(page: Page) {
  await open(page, chip(2));
  const register = registerIn(page, "DMA0_CTRL");
  await register.press("e");
  await expect(page.getByRole("menuitem", { name: "New enum" })).toBeVisible();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  const name = box(page, "Enum name");
  await expect(name).toBeFocused();
  await page.keyboard.type("my_mode_e");
  return { register, name };
}

test("ArrowDown on + Value keeps the enum draft in the open register", async ({ page }) => {
  const { register, name } = await draftEnum(page);
  for (let i = 0; i < 8; i++) await page.keyboard.press("Tab");
  const add = page.getByRole("button", { name: "+ Value" });
  await expect(add).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(register).toHaveAttribute("aria-expanded", "true");
  await expect(add).toBeFocused();
  await expect(name).toHaveValue("my_mode_e");
  await page.keyboard.press("Enter");
  await expect(box(page, "Value 2 name")).toBeFocused();
});

test("a draft stays open when tabbing to Properties and Back to registers", async ({ page }) => {
  const { name } = await draftEnum(page);
  for (let i = 0; i < 8; i++) await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("button", { name: "+ Field" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  const properties = page.getByRole("button", { name: "Properties", exact: true });
  await expect(properties).toBeFocused();
  await page.keyboard.press("p");
  await expect(properties).toBeFocused();
  await expect(name).toHaveValue("my_mode_e");
  const back = page.getByRole("button", { name: "Back to registers" });
  for (let i = 0; i < 8 && !(await back.and(page.locator(":focus")).count()); i++) {
    await page.keyboard.press("Shift+Tab");
  }
  await expect(back).toBeFocused();
  await page.keyboard.press("n");
  await expect(box(page, "New register name")).toHaveCount(0);
  await expect(back).toBeFocused();
  await expect(name).toHaveValue("my_mode_e");
});

test("editor buttons cannot start register deletion or move focus to the map", async ({ page }) => {
  await open(page, chip(2));
  const register = registerIn(page, "DMA0_CTRL");
  await register.press("p");
  await expect(box(page, "Description")).toBeFocused();
  for (const name of [
    "Hardware write enable",
    "+ Field",
    "Properties",
    "dma0_ctrl_value reset enum",
    "Next register",
    "Back to registers",
  ]) {
    const button = page.getByRole("button", { name, exact: true });
    await button.press("Delete");
    await expect(strip(page)).not.toContainText("Delete 1 register");
    await page.keyboard.press("n");
    if (name !== "Properties") await page.keyboard.press("p");
    await page.keyboard.press("r");
    await expect(button).toBeFocused();
  }
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("button", { name: "Back to registers" })).toBeFocused();
  await page.keyboard.press("Space");
  await expect(register).toBeFocused();
  await expect(registerIn(page, "DMA0_STATUS")).toBeVisible();
});

test("the bit range button accepts Commands and its dialog owns the keyboard", async ({ page }) => {
  await open(page, chip(2));
  await registerIn(page, "DMA0_CTRL").press("Enter");
  const button = page.getByRole("button", { name: "mode bit range" });
  await button.press("r");
  await expect(button).toBeFocused();
  await button.press("Control+k");
  const commands = page.getByRole("combobox", { name: "Commands" });
  await expect(commands).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();
  const key = { key: "ArrowDown", altKey: true };
  expect(await keydown(button, { ...key, isComposing: true })).toBe(true);
  expect(await keydown(button, { ...key, modifierAltGraph: true })).toBe(true);
  await page.keyboard.press("Alt+ArrowDown");
  const dialog = page.getByRole("dialog", { name: "mode bit range" });
  const msb = dialog.getByRole("spinbutton", { name: "MSB" });
  await expect(msb).toBeFocused();
  await page.keyboard.press("Control+k");
  await page.keyboard.press("Control+e");
  await expect(msb).toBeFocused();
  await expect(commands).toHaveCount(0);
  await expect(editor(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(box(page, "mode bits")).toBeFocused();
});

test("Commands offers edits for the first register but moves only a selection", async ({
  page,
}) => {
  await open(page, chip(3));
  const moves = page.getByRole("option", { name: /^(Group…|Move to address|Delete)$/u });
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("option", { name: "Register identifier" })).toBeVisible();
  await expect(moves).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.keyboard.press("F2");
  await expect(box(page, "Register name")).toHaveValue("DMA0_CTRL");
  await page.keyboard.press("Control+k");
  await expect(moves).toHaveCount(3);
});

test("Escape returns from each navigation button to the register diagram before the map", async ({
  page,
}) => {
  await open(page, chip(3));
  const middle = registerIn(page, "DMA0_STATUS");
  await middle.press("Enter");
  for (const name of ["Back to registers", "Previous register", "Next register"]) {
    await page.getByRole("button", { name }).press("Escape");
    await expect(middle).toBeFocused();
    await expect(middle).toBeInViewport();
    await expect(box(page, "Register name")).toHaveValue("DMA0_STATUS");
  }
  await page.keyboard.press("Escape");
  await expect(middle).toBeFocused();
  await expect(registerIn(page, "DMA0_MASK")).toBeVisible();
});

test("register shortcuts work on navigation and toolbar buttons and in Declaration", async ({
  page,
}) => {
  await open(page, chip(2));
  const first = registerIn(page, "DMA0_CTRL");
  const second = registerIn(page, "DMA0_STATUS");
  await first.press("Enter");
  await page.getByRole("button", { name: "More", exact: true }).press("Enter");
  await page.getByRole("menuitem", { name: "Edit group" }).press("Alt+Shift+ArrowDown");
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(box(page, "Register name")).toHaveValue("DMA0_CTRL");
  await page.keyboard.press("Escape");
  for (const name of ["Next register", "Back to registers", "Properties", "More"]) {
    await page.getByRole("button", { name, exact: true }).press("Alt+Shift+ArrowDown");
    await expect(second).toBeFocused();
    await page.getByRole("button", { name: "Previous register" }).press("Alt+Shift+ArrowUp");
    await expect(first).toBeFocused();
  }
  await page.getByRole("button", { name: "Declaration" }).click();
  await page.getByLabel("Declaration").press("Alt+Shift+ArrowDown");
  await expect(second).toBeFocused();
});

test("closed access and Properties controls step between registers without editing", async ({
  page,
}) => {
  const source = chip(2);
  await open(page, source);
  const first = registerIn(page, "DMA0_CTRL");
  const second = registerIn(page, "DMA0_STATUS");
  await first.press("Enter");
  const software = page.getByRole("combobox", { name: "mode SW" });
  const picker = page.locator("select:open");
  await software.press("Alt+Shift+ArrowUp");
  await expect(picker).toHaveCount(0);
  await expect(software).toBeFocused();
  await page.keyboard.press("Alt+Shift+ArrowDown");
  await expect(second).toBeFocused();
  await page.getByRole("combobox", { name: "mode HW" }).press("Alt+Shift+ArrowUp");
  await expect(first).toBeFocused();
  await first.press("p");
  await page.getByRole("combobox", { name: "On read" }).press("Alt+Shift+ArrowDown");
  await expect(second).toBeFocused();
  await second.press("p");
  await page.getByRole("button", { name: /^Enum encoding/u }).press("Alt+Shift+ArrowUp");
  await expect(first).toBeFocused();
  expect(await textOf(page)).toBe(source);

  await software.press("Alt+ArrowDown");
  await expect(picker).toHaveAccessibleName("mode SW");
  await page.keyboard.press("Alt+Shift+ArrowDown");
  await expect(picker).toHaveAccessibleName("mode SW");
  await expect(first).toBeVisible();
});

for (const column of ["reset", "value"]) {
  test(`closed ${column} menus step between fields and registers before and after use`, async ({
    page,
  }) => {
    const source = `addrmap top {
      enum mode_e { IDLE = 0; RUN = 1; };
      reg cfg_t {
        field { encode = mode_e; } high[3:2] = 0;
        field { encode = mode_e; } low[1:0] = 0;
      };
      cfg_t FIRST;
      cfg_t SECOND;
      cfg_t THIRD;
    };`;
    await open(page, source);
    const first = registerIn(page, "FIRST");
    const second = registerIn(page, "SECOND");
    const high = page.getByRole("button", { name: `high ${column} enum` });
    const low = page.getByRole("button", { name: `low ${column} enum` });
    await first.press("Enter");
    for (const used of [false, true]) {
      if (column === "value") await page.keyboard.press("d");
      if (used) {
        await low.press("Enter");
        await expect(page.getByRole("menu")).toBeVisible();
        await page.keyboard.press("Alt+Shift+ArrowUp");
        await expect(page.getByRole("menu")).toBeVisible();
        await page.keyboard.press("Escape");
        await expect(low).toBeFocused();
      }
      await low.focus();
      expect(await keydown(low, { key: "ArrowUp", keyCode: 229 })).toBe(true);
      await expect(low).toBeFocused();
      await page.keyboard.press("Shift+Enter");
      await expect(high).toBeFocused();
      await low.press(used ? "Alt+Shift+ArrowUp" : "Alt+Shift+ArrowDown");
      await expect(used ? first : second).toBeFocused();
      await expect(page.getByRole("menu")).toHaveCount(0);
    }
  });
}

test("register shortcuts work in clean field inputs and leave composition alone", async ({
  page,
}) => {
  await open(page, chip(2));
  await registerIn(page, "DMA0_CTRL").press("i");
  const field = box(page, "dma0_ctrl_value name");
  await expect(field).toBeFocused();
  const step = { key: "ArrowDown", altKey: true, shiftKey: true };
  expect(await keydown(field, { ...step, isComposing: true })).toBe(true);
  expect(await keydown(field, { ...step, modifierAltGraph: true })).toBe(true);
  await page.keyboard.press("Alt+Shift+ArrowDown");
  await expect(box(page, "Register name")).toHaveValue("DMA0_STATUS");
  await box(page, "mode bits").press("Alt+Shift+ArrowUp");
  await expect(box(page, "Register name")).toHaveValue("DMA0_CTRL");
});

test("Shift+Arrow leaves register navigation available in the editor", async ({ page }) => {
  await open(page, chip(3));
  const middle = registerIn(page, "DMA0_STATUS");
  await middle.press("Enter");
  for (const key of ["Shift+ArrowDown", "Shift+ArrowUp"]) {
    await page.keyboard.press(key);
    await expect(middle).toBeFocused();
    await expect(page.getByRole("button", { name: "Next register" })).toBeEnabled();
  }
  await page.keyboard.press("Alt+Shift+ArrowDown");
  await expect(box(page, "Register name")).toHaveValue("DMA0_MASK");
});

for (const key of ["Shift+ArrowDown", "Shift+ArrowUp"]) {
  test(`${key} after Collapse all cannot select a hidden register`, async ({ page }) => {
    const source = chip(3);
    await open(page, source);
    const first = registerIn(page, "DMA0_CTRL");
    await first.press("Enter");
    await expect(first).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(first).toBeFocused();
    await page.getByRole("button", { name: "Collapse all" }).press("Enter");
    await expect(page.getByRole("button", { name: "Expand all" })).toBeFocused();
    await expect(first).toBeHidden();
    await page.keyboard.press(key);
    const group = page.getByRole("button", { name: "chip, 3 registers" });
    await expect(group).toBeFocused();
    await expect(page.getByRole("button", { name: "Group registers" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await page.keyboard.press("Delete");
    await expect(page.getByRole("group", { name: "Command", exact: true })).toHaveCount(0);
    await expect(group).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowDown");
    await expect(first).toBeFocused();
    await page.keyboard.press("Shift+ArrowDown");
    await expect(registerIn(page, "DMA0_STATUS")).toBeFocused();
    await expect(strip(page)).toContainText("2 registers");
    await page.keyboard.press("Escape");
    expect(await textOf(page)).toBe(source);
  });
}

test("a group heading cannot jump to a hidden or previously focused register", async ({ page }) => {
  const source = chip(3).replace("0x20210008", "0x20220000");
  await open(page, source);
  await page.getByRole("button", { name: "Collapse all" }).press("Enter");
  const first = page.getByRole("button", { name: "chip, 2 registers" });
  const second = page.getByRole("button", { name: "chip, 1 register" });
  await page.keyboard.press("Home");
  await expect(first).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(second).toBeFocused();
  await page.keyboard.press("F2");
  await expect(second).toBeFocused();
  await expect(first).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("combobox", { name: "Commands" })).toBeFocused();
  await expect(page.getByRole("option", { name: "Register identifier" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(second).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  const last = registerIn(page, "DMA0_MASK");
  await expect(last).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(first).toBeFocused();
  for (const key of ["F2", "r", "Shift+ArrowUp", "Delete"]) {
    await page.keyboard.press(key);
    await expect(first).toBeFocused();
  }
  await page.keyboard.press("ArrowDown");
  await expect(last).toBeFocused();
  await page.keyboard.press("F2");
  await expect(box(page, "Register name")).toHaveValue("DMA0_MASK");
  expect(await textOf(page)).toBe(source);
});

test("switching panes reveals the selected register and respects an invalid edit", async ({
  page,
}) => {
  await open(page, chip(120));
  const register = registerIn(page, "DMA0_STATUS");
  await register.press("Control+e");
  await expect(editor(page)).toBeFocused();
  await page.locator("#registers").evaluate((map) => map.scrollTo(0, map.scrollHeight));
  await expect(register).not.toBeInViewport();
  await page.keyboard.press("Meta+\\");
  await expect(register).toBeFocused();
  await expect(register).toBeInViewport();
  await page.keyboard.press("F2");
  const name = box(page, "Register name");
  await name.fill("9bad");
  await page.keyboard.press("Control+\\");
  await expect(name).toBeFocused();
  await expect(name).toHaveValue("9bad");
  await expect(name).toHaveAttribute("aria-invalid", "true");
});

test("Alt+R reverts a change only once and without extra modifiers", async ({ page }) => {
  await open(page, chip(3));
  const register = registerIn(page, "DMA0_CTRL");
  await register.press("Enter");
  await box(page, "Address").fill("0x20211000");
  await page.keyboard.press("Enter");
  await register.press("c");
  const change = page.locator("[id^=change-]").filter({ hasText: "DMA0_CTRL" });
  await change.press("Space");
  for (const flags of [
    { ctrlKey: true },
    { metaKey: true },
    { shiftKey: true },
    { repeat: true },
  ]) {
    const chord = { key: "r", code: "KeyR", altKey: true, ...flags };
    expect(await keydown(change, chord), JSON.stringify(flags)).toBe(true);
  }
  await page.keyboard.press("Alt+r");
  await expect(change).toHaveCount(0);
});
