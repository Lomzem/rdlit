import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  box,
  caretLine,
  chip,
  editor,
  expectAboveStrips,
  expectNoStrip,
  expectStrip,
  fieldIn,
  fileIn,
  formatPanel,
  open,
  registerIn,
  strip,
} from "./chip.ts";

/** Presses the keys as the page shows them. */
function press(page: Page, shown: string) {
  const names: Readonly<Record<string, string>> = {
    Ctrl: "Control",
    "↓": "ArrowDown",
    "↑": "ArrowUp",
    "→": "ArrowRight",
    "←": "ArrowLeft",
    Esc: "Escape",
    Del: "Delete",
  };
  const keys = shown
    .split(" ")
    .map((key) => names[key] ?? (key.length === 1 ? key.toLowerCase() : key));
  return page.keyboard.press(keys.join("+"));
}

function keysIn(page: Page) {
  return page.getByRole("region", { name: "Keys" });
}

/** The semicolon after the first field is gone. */
async function breakText(page: Page) {
  await press(page, "Ctrl E");
  await editor(page).getByText("start[0:0]").first().click();
  await page.keyboard.press("End");
  await page.keyboard.press("Backspace");
  await expect(page.getByRole("status").filter({ hasText: "Missing ;" })).toBeVisible();
  await press(page, "Ctrl E");
}

/** The disk takes nothing. */
function refuseFiles(page: Page) {
  return page.evaluate(() => {
    Object.assign(globalThis, {
      showSaveFilePicker: () => Promise.reject(new Error("The dialog is open")),
    });
  });
}

/** The lines of the list of keys, such as `Map: Find` with its keys. */
async function listedKeys(page: Page) {
  return keysIn(page)
    .locator("section:not(:has([data-mark])) li")
    .evaluateAll((rows) =>
      rows.map((row) => ({
        label: `${row.closest("section")?.querySelector("h2")?.textContent}: ${row.querySelector("span")?.textContent}`,
        keys: Array.from(row.querySelectorAll("kbd"), (key) => key.textContent),
      })),
    );
}

/** How the page paints some bits. */
async function looks(page: Page, selector: string) {
  const blocks = await page.locator(selector).all();
  return Promise.all(
    blocks.map((block) =>
      block.evaluate((element) => {
        const { backgroundColor } = getComputedStyle(element);
        const { top, height, background } = getComputedStyle(element, "::after");
        return `${backgroundColor} ${top.length < 4 ? "top" : "bottom"} ${height} ${background}`;
      }),
    ),
  );
}

/** `DMA0_MASK` gets another address, which breaks software. */
async function moveMask(page: Page) {
  await registerIn(page, "DMA0_MASK").press("Enter");
  await box(page, "Address").fill("0x20211000");
  await page.keyboard.press("Enter");
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl, unsaved");
  await page.getByRole("button", { name: "Back to registers" }).click();
  await expect(registerIn(page, "DMA0_MASK")).toBeFocused();
  await registerIn(page, "DMA0_CTRL").focus();
}

/** The row of `DMA0_MASK` in the list of changes. */
async function openChanges(page: Page) {
  await moveMask(page);
  await page.keyboard.press("c");
  const row = page.locator("[id^=change-]").filter({ hasText: "DMA0_MASK" });
  await row.focus();
  return row;
}

type Press = (key: string) => Promise<void>;
type Effect = (page: Page, keys: readonly string[], act: Press) => Promise<void>;

function jumpTo(control: (page: Page) => Locator): Effect {
  return async (page, [key = ""], act) => {
    await registerIn(page, "DMA0_CTRL").focus();
    await act(key);
    await expect(control(page)).toBeFocused();
  };
}

async function newEnum(page: Page, key = "E") {
  await registerIn(page, "DMA0_CTRL").focus();
  await press(page, key);
  const item = page.getByRole("menuitem", { name: "New enum" });
  await expect(item).toBeVisible();
  await page.keyboard.press("End");
  await expect(item).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(box(page, "Enum name")).toBeFocused();
}

/** What the page does after the key, from a map with an open register if it is about fields. */
const effects: Readonly<Record<string, Effect>> = {
  "Map: Find": async (page, [key = ""], act) => {
    await act(key);
    await expect(page.getByRole("textbox", { name: "Find" })).toBeFocused();
  },
  "Map: Next or previous": async (page, [next = "", previous = ""], act) => {
    await registerIn(page, "DMA0_STATUS").focus();
    await act(next);
    await expect(registerIn(page, "DMA0_MASK")).toBeFocused();
    await act(previous);
    await expect(registerIn(page, "DMA0_STATUS")).toBeFocused();
  },
  "Map: First or last": async (page, [first = "", last = ""], act) => {
    await act(last);
    await expect(registerIn(page, "DMA0_LIMIT")).toBeFocused();
    await act(first);
    await expect(registerIn(page, "DMA0_CTRL")).toBeFocused();
  },
  "Map: Open register": async (page, [key = ""], act) => {
    await registerIn(page, "DMA0_MASK").focus();
    await act(key);
    await expect(page.getByRole("table", { name: "Fields" })).toBeVisible();
    await expect(registerIn(page, "DMA0_MASK")).toHaveAttribute("aria-expanded", "true");
  },
  "Map: Register identifier": jumpTo((page) => box(page, "Register name")),
  "Map: Address": jumpTo((page) => box(page, "Address")),
  "Map: Full source": async (page, [key = ""], act) => {
    await act(key);
    await expect(editor(page)).toBeFocused();
  },
  "Map: Changes": async (page, [key = ""], act) => {
    await act(key);
    await expect(page.getByRole("button", { name: "Changes" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await act(key);
    await expect(registerIn(page, "DMA0_CTRL")).toBeVisible();
  },
  "Changes: Next break": async (page, [key = ""], act) => {
    await moveMask(page);
    await act(key);
    await expect(box(page, "Register name")).toHaveValue("DMA0_MASK");
    await registerIn(page, "DMA0_MASK").focus();
    await page.keyboard.press("c");
    await act(key);
    const row = page.locator("[id^=change-]").filter({ hasText: "DMA0_MASK" });
    await expect(row).toHaveAttribute("aria-expanded", "true");
  },
  "Changes: Open register": async (page, [key = ""], act) => {
    await openChanges(page);
    await act(key);
    await expect(box(page, "Register name")).toHaveValue("DMA0_MASK");
  },
  "Changes: Show details": async (page, [key = ""], act) => {
    const row = await openChanges(page);
    await act(key);
    await expect(row).toHaveAttribute("aria-expanded", "true");
  },
  "Changes: Revert": async (page, [key = ""], act) => {
    const row = await openChanges(page);
    await page.keyboard.press("Space");
    await act(key);
    await expect(row).toHaveCount(0);
  },
  "Map: Select": async (page, [key = ""], act) => {
    await registerIn(page, "DMA0_MASK").focus();
    await act(key);
    await expect(strip(page)).toContainText("1 register");
  },
  "Map: Select more": async (page, [next = "", previous = ""], act) => {
    await registerIn(page, "DMA0_MASK").focus();
    await act(next);
    await expect(strip(page)).toContainText("2 registers");
    await act(previous);
    await expect(strip(page)).toContainText("1 register");
  },
  "Map: + Register": async (page, [key = ""], act) => {
    await registerIn(page, "DMA0_MASK").focus();
    await act(key);
    await expect(box(page, "New register name")).toBeFocused();
  },
  "Map: Add another register": async (page, [key = ""], act) => {
    await registerIn(page, "DMA0_LIMIT").press("n");
    const name = box(page, "New register name");
    await name.fill("DATA");
    await act(key);
    await expect(registerIn(page, "DATA")).toBeVisible();
    await expect(name).toBeFocused();
    await expect(name).not.toHaveValue("DATA");
  },
  "Map: Group…": async (page, [key = ""], act) => {
    await registerIn(page, "DMA0_MASK").focus();
    await act(key);
    await expect(page.getByPlaceholder("Group name")).toBeFocused();
  },
  "Map: Move to address": async (page, [key = ""], act) => {
    await registerIn(page, "DMA0_MASK").focus();
    await act(key);
    await expect(box(page, "Destination address")).toBeFocused();
  },
  "Map: Delete": async (page, [key = ""], act) => {
    await registerIn(page, "DMA0_MASK").focus();
    await act(key);
    await expect(strip(page)).toContainText("Delete 1 register");
  },
  "Fields: Previous register": async (page, [key = ""], act) => {
    await registerIn(page, "DMA0_STATUS").press("Enter");
    await act(key);
    await expect(box(page, "Register name")).toHaveValue("DMA0_CTRL");
  },
  "Fields: Next register": async (page, [key = ""], act) => {
    await registerIn(page, "DMA0_STATUS").press("Enter");
    await act(key);
    await expect(box(page, "Register name")).toHaveValue("DMA0_MASK");
  },
  "Fields: Next or previous": async (page, [next = "", previous = ""], act) => {
    await registerIn(page, "DMA0_CTRL").press("Enter");
    await fieldIn(page, "start").focus();
    await act(previous);
    await expect(fieldIn(page, "mode")).toBeFocused();
    await act(next);
    await expect(fieldIn(page, "start")).toBeFocused();
  },
  "Fields: Next or previous value": async (page, [next = "", previous = ""], act) => {
    await registerIn(page, "DMA0_CTRL").press("Enter");
    await box(page, "start bits").focus();
    await page.keyboard.press("End");
    await act(next);
    await expect(fieldIn(page, "start")).toBeFocused();
    await page.keyboard.press("Home");
    await act(previous);
    await expect(box(page, "start bits")).toBeFocused();
  },
  "Fields: Next field": async (page, [key = ""], act) => {
    await registerIn(page, "DMA0_CTRL").press("Enter");
    await fieldIn(page, "mode").focus();
    await act(key);
    await expect(fieldIn(page, "start")).toBeFocused();
    await act(key);
    await expect(registerIn(page, "DMA0_CTRL")).toBeFocused();
  },
  "Fields: Previous field": async (page, [key = ""], act) => {
    await registerIn(page, "DMA0_CTRL").press("Enter");
    await fieldIn(page, "start").focus();
    await act(key);
    await expect(fieldIn(page, "mode")).toBeFocused();
  },
  "Fields: Field identifier": jumpTo((page) => fieldIn(page, "dma0_ctrl_value")),
  "Fields: Bits": jumpTo((page) => box(page, "dma0_ctrl_value bits")),
  "Fields: Bit range": async (page, [key = ""], act) => {
    await registerIn(page, "DMA0_CTRL").press("[");
    await expect(box(page, "dma0_ctrl_value bits")).toBeFocused();
    await act(key);
    const dialog = page.getByRole("dialog", { name: "dma0_ctrl_value bit range" });
    await expect(dialog.getByRole("spinbutton", { name: "MSB" })).toBeFocused();
  },
  "Fields: Software access": jumpTo((page) =>
    page.getByRole("combobox", { name: "dma0_ctrl_value SW" }),
  ),
  "Fields: Hardware access": jumpTo((page) =>
    page.getByRole("combobox", { name: "dma0_ctrl_value HW" }),
  ),
  "Fields: Reset": jumpTo((page) => box(page, "dma0_ctrl_value reset")),
  "Fields: Enum": (page, [key = ""]) => newEnum(page, key),
  "Fields: Enum row": async (page, [next = "", previous = ""], act) => {
    await newEnum(page);
    await act(next);
    await expect(box(page, "Value 0 name")).toBeFocused();
    await act(previous);
    await expect(box(page, "Enum name")).toBeFocused();
  },
  "Fields: + Enum value": async (page, [key = ""], act) => {
    await newEnum(page);
    await act(key);
    await expect(box(page, "Value 2 name")).toBeFocused();
  },
  "Fields: + Field": jumpTo((page) => fieldIn(page, "FIELD_4")),
  "Fields: Properties": jumpTo((page) => box(page, "Description")),
  "Fields: Decode": jumpTo((page) => box(page, "Hex value")),
  "Fields: Push": async (page, [key = ""], act) => {
    await registerIn(page, "DMA0_CTRL").press("Enter");
    await box(page, "Address").fill("0x20210004");
    await act(key);
    await expect(strip(page)).toContainText("Push 7");
    await expect(strip(page).getByRole("button", { name: "Undo" })).toBeVisible();
  },
  "Source: Map": async (page, [key = ""], act) => {
    await press(page, "Ctrl E");
    await expect(editor(page)).toBeFocused();
    await act(key);
    await expect(editor(page)).toHaveCount(0);
  },
  "Source: Switch pane": async (page, [key = ""], act) => {
    const register = registerIn(page, "DMA0_STATUS");
    await register.press("Control+e");
    await expect(editor(page)).toBeFocused();
    await act(key);
    await expect(register).toBeFocused();
    await expect(editor(page)).toBeVisible();
    await act(key);
    await expect(editor(page)).toBeFocused();
  },
  "Source: Next error": async (page, [key = ""], act) => {
    await breakText(page);
    await act(key);
    await expect(editor(page)).toBeFocused();
    await expect.poll(() => caretLine(page)).toBe("3");
  },
  "Source: Repair": async (page, [key = ""], act) => {
    await breakText(page);
    await act(key);
    await expectNoStrip(page);
  },
  "Source: Format": async (page, [key = ""], act) => {
    await act(key);
    await expect(formatPanel(page)).toBeVisible();
  },
  "File: Undo": async (page, [key = ""], act) => {
    await breakText(page);
    await act(key);
    await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
  },
  "File: Redo": async (page, keys, act) => {
    await breakText(page);
    for (const key of keys) {
      await press(page, "Ctrl Z");
      await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
      await act(key);
      await expect(fileIn(page)).toHaveAccessibleName("chip.rdl, unsaved");
    }
  },
  "File: Save": async (page, [key = ""], act) => {
    await refuseFiles(page);
    await act(key);
    await expectStrip(page, "Save refused · Disk error", ["Retry", "Save copy", "×"]);
  },
  // Without a file API.
  "File: Download": async (page, [key = ""], act) => {
    const download = page.waitForEvent("download");
    await act(key);
    expect((await download).suggestedFilename()).toBe("chip.rdl");
  },
  "File: Close": async (page, [key = ""], act) => {
    await registerIn(page, "DMA0_CTRL").press("Enter");
    await act(key);
    await expect(page.getByRole("table", { name: "Fields" })).toHaveCount(0);
  },
  "File: Commands": async (page, [key = ""], act) => {
    await act(key);
    await expect(page.getByRole("combobox", { name: "Commands" })).toBeFocused();
  },
  "File: Keys": async (page, [key = ""], act) => {
    await act(key);
    await expect(keysIn(page)).toBeVisible();
  },
};

test("shows the group of the place first, and gives the focus back", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, chip(40));
  const groups = keysIn(page).getByRole("heading");
  const register = registerIn(page, "DMA0_STATUS");
  await register.focus();
  await page.keyboard.press("?");
  await expect(groups).toHaveCount(6);
  await expect(groups.first()).toHaveText("Map");
  await expect(keysIn(page).locator(".current")).toHaveText(/^Map/u);
  await page.keyboard.press("Escape");
  await expect(keysIn(page)).toHaveCount(0);
  await expect(register).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("?");
  await expect(keysIn(page).locator(".current")).toHaveText(/^Fields/u);
  await page.keyboard.press("?");
  await expect(register).toBeFocused();
  await page.keyboard.press("Control+e");
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type("?");
  await expect(editor(page)).toContainText("?");
  await page.keyboard.press("Control+z");
  await page.getByRole("button", { name: "Shortcut keys" }).click();
  await expect(keysIn(page)).toBeFocused();
  await expect(keysIn(page).locator(".current")).toHaveText(/^Source/u);
  await page.getByRole("button", { name: "Close Esc" }).click();
  await expect(keysIn(page)).toHaveCount(0);
});

/** The commands that also work while something covers the map. */
const ANYWHERE = [
  "Map: Find",
  "Map: Full source",
  "Map: Changes",
  "Source: Map",
  "Source: Next error",
  "Source: Repair",
  "Source: Format",
  "File: Undo",
  "File: Redo",
  "File: Save",
  "File: Download",
];

/** The command that only a browser with the other kind of file access has. */
function isElsewhere(label: string, browserName: string) {
  return label === (browserName === "firefox" ? "File: Save" : "File: Download");
}

/** The keys of a command as the list shows them. The list stays open. */
async function keysOf(page: Page, label: string) {
  await press(page, "?");
  const listed = await listedKeys(page);
  return listed.find((row) => row.label === label)?.keys ?? [];
}

test("the list has each key that a test tries, and no other", async ({ page, browserName }) => {
  await open(page, chip(8));
  await press(page, "?");
  const listed = await listedKeys(page);
  const wanted = Object.keys(effects).filter((label) => !isElsewhere(label, browserName));
  expect(listed.map(({ label }) => label).toSorted()).toEqual(wanted.toSorted());
});

for (const [label, effect] of Object.entries(effects)) {
  test(`${label} does what it says`, async ({ page, browserName }) => {
    test.skip(isElsewhere(label, browserName));
    await open(page, chip(8));
    const keys = await keysOf(page, label);
    await press(page, "Esc");
    await effect(page, keys, (key) => press(page, key));
  });
}

for (const label of ANYWHERE) {
  test(`${label} closes the list of keys first`, async ({ page, browserName }) => {
    test.skip(isElsewhere(label, browserName));
    await open(page, chip(8));
    const keys = await keysOf(page, label);
    await press(page, "Esc");
    await effects[label]?.(page, keys, async (key) => {
      await page.locator("header").getByRole("button", { name: "Full source" }).focus();
      await press(page, "?");
      await expect(keysIn(page)).toBeFocused();
      await press(page, key);
      await expect(keysIn(page)).toHaveCount(0);
    });
  });
}

test("a click in the header closes the list of keys too", async ({ page }) => {
  await open(page, chip(8));
  await breakText(page);
  const find = page.getByRole("textbox", { name: "Find" });
  await page.getByRole("button", { name: "Shortcut keys" }).click();
  await find.click();
  await expect(keysIn(page)).toHaveCount(0);
  await press(page, "Esc");
  await expect(find).not.toBeFocused();
  await press(page, "?");
  await page.getByRole("button", { name: "Undo" }).first().click();
  await expect(keysIn(page)).toHaveCount(0);
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
});

test("each key works while Format is open", async ({ page, browserName }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, chip(40));
  const panel = formatPanel(page);
  await press(page, "Ctrl Shift F");
  await panel.getByRole("button", { name: "8", exact: true }).click();
  await press(page, "/");
  await expect(page.getByRole("textbox", { name: "Find" })).toBeFocused();
  await press(page, "Esc");
  await press(page, "?");
  await expect(keysIn(page)).toBeFocused();
  await press(page, "Esc");
  await expect(keysIn(page)).toHaveCount(0);
  await press(page, "Ctrl E");
  await expect(editor(page)).toBeFocused();
  // It keeps the choice.
  await press(page, "Ctrl Shift F");
  await press(page, "F8");
  await press(page, "Ctrl .");
  await expect(panel.getByRole("button", { name: "8", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  if (browserName !== "firefox") {
    await refuseFiles(page);
    await press(page, "Ctrl S");
    await expectStrip(page, "Save refused · Disk error", ["Retry", "Save copy", "×"]);
    await expectAboveStrips(page, panel);
  }
  await press(page, "Esc");
  await expect(panel).toHaveCount(0);
  await expect(editor(page)).toBeVisible();
});

test("shows each mark as the map draws it", async ({ page }) => {
  const fields = [
    "field { sw = r; } a[8];",
    "field { sw = w; } b[8];",
    "field { sw = rw; onwrite = woclr; } c[8];",
  ].join(" ");
  await open(page, `addrmap top { reg { ${fields} } ALL; };`);
  const drawn = await looks(page, "[data-node] [data-field]");
  await page.keyboard.press("?");
  const shown = await looks(page, "[data-mark] [data-access]");
  expect(drawn).toHaveLength(3);
  expect(shown.toSorted()).toEqual(drawn.toSorted());
});

test("fits a phone in one column, and scrolls by key", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 700 });
  await open(page, chip(8));
  await page.getByRole("button", { name: "Shortcut keys" }).click();
  await expect(keysIn(page)).toBeFocused();
  const { width, top } = await keysIn(page).evaluate((view) => {
    return { width: view.scrollWidth - view.clientWidth, top: view.getBoundingClientRect().top };
  });
  expect(width).toBe(0);
  expect(top).toBeGreaterThan(0);
  await page.keyboard.press("End");
  const last = keysIn(page).getByRole("listitem").last();
  await expect(last).toBeInViewport({ ratio: 1 });
});
