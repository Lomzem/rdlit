import { expect, test, type Page } from "@playwright/test";
import {
  caretLine,
  chip,
  choose,
  editor,
  expectNoStrip,
  expectStrip,
  fileIn,
  formatPanel,
  open,
  registerIn,
} from "./chip.ts";

/** Presses the keys as the page shows them. */
function press(page: Page, shown: string) {
  const names: Readonly<Record<string, string>> = {
    Ctrl: "Control",
    "↓": "ArrowDown",
    "↑": "ArrowUp",
    Esc: "Escape",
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

/** The lines of the list of keys, such as `Map: Find` with its keys. */
async function listedKeys(page: Page) {
  const rows = await keysIn(page).locator("section:not(:has([data-mark])) li").all();
  return Promise.all(
    rows.map(async (row) => {
      const group = await row.locator("xpath=../../h2").textContent();
      const label = await row.locator("span").first().textContent();
      return { label: `${group}: ${label}`, keys: await row.locator("kbd").allTextContents() };
    }),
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

/** What the page does after the key, from a map with an open register if it is about fields. */
const effects: Readonly<Record<string, (page: Page, keys: readonly string[]) => Promise<void>>> = {
  "Map: Find": async (page, [key = ""]) => {
    await press(page, key);
    await expect(page.getByRole("textbox", { name: "Find" })).toBeFocused();
  },
  "Map: Next or previous": async (page, [next = "", previous = ""]) => {
    await registerIn(page, "DMA0_STATUS").focus();
    await press(page, next);
    await expect(registerIn(page, "DMA0_MASK")).toBeFocused();
    await press(page, previous);
    await expect(registerIn(page, "DMA0_STATUS")).toBeFocused();
  },
  "Map: First or last": async (page, [first = "", last = ""]) => {
    await press(page, last);
    await expect(registerIn(page, "DMA0_LIMIT")).toBeFocused();
    await press(page, first);
    await expect(registerIn(page, "DMA0_CTRL")).toBeFocused();
  },
  "Map: Open register": async (page, [key = ""]) => {
    await registerIn(page, "DMA0_MASK").focus();
    await press(page, key);
    await expect(page.getByRole("table", { name: "Fields" })).toBeVisible();
    await expect(registerIn(page, "DMA0_MASK")).toHaveAttribute("aria-expanded", "true");
  },
  "Map: Full source": async (page, [key = ""]) => {
    await press(page, key);
    await expect(editor(page)).toBeFocused();
  },
  "Fields: Next or previous": async (page, [next = "", previous = ""]) => {
    await registerIn(page, "DMA0_CTRL").press("Enter");
    await page.locator("#field-0").focus();
    await press(page, next);
    await expect(page.locator("#field-1")).toBeFocused();
    await press(page, previous);
    await expect(page.locator("#field-0")).toBeFocused();
  },
  "Fields: First or last": async (page, [first = "", last = ""]) => {
    await registerIn(page, "DMA0_CTRL").press("Enter");
    await page.locator("#field-1").focus();
    await press(page, last);
    await expect(page.locator("#field-2")).toBeFocused();
    await press(page, first);
    await expect(page.locator("#field-0")).toBeFocused();
  },
  "Fields: Next field": async (page, [key = ""]) => {
    await registerIn(page, "DMA0_CTRL").press("Enter");
    await page.locator("#field-1").focus();
    await press(page, key);
    await expect(page.locator("#field-2")).toBeFocused();
    await press(page, key);
    await expect(registerIn(page, "DMA0_CTRL")).toBeFocused();
  },
  "Source: Map": async (page, [key = ""]) => {
    await press(page, "Ctrl E");
    await expect(editor(page)).toBeFocused();
    await press(page, key);
    await expect(editor(page)).toHaveCount(0);
  },
  "Source: Next error": async (page, [key = ""]) => {
    await breakText(page);
    await press(page, key);
    await expect(editor(page)).toBeFocused();
    await expect.poll(() => caretLine(page)).toBe("3");
  },
  "Source: Repair": async (page, [key = ""]) => {
    await breakText(page);
    await press(page, key);
    await expectNoStrip(page);
  },
  "Source: Format": async (page, [key = ""]) => {
    await press(page, key);
    await expect(formatPanel(page)).toBeVisible();
  },
  "File: Undo": async (page, [key = ""]) => {
    await breakText(page);
    await press(page, key);
    await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
  },
  "File: Redo": async (page, keys) => {
    await breakText(page);
    for (const key of keys) {
      await press(page, "Ctrl Z");
      await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
      await press(page, key);
      await expect(fileIn(page)).toHaveAccessibleName("chip.rdl, unsaved");
    }
  },
  "File: Save": async (page, [key = ""]) => {
    await page.evaluate(() => {
      Object.assign(globalThis, {
        showSaveFilePicker: () => Promise.reject(new Error("The dialog is open")),
      });
    });
    await press(page, key);
    await expectStrip(page, "Save refused · Disk error", ["Retry", "Save copy", "×"]);
  },
  // Without a file API.
  "File: Download": async (page, [key = ""]) => {
    const download = page.waitForEvent("download");
    await press(page, key);
    expect((await download).suggestedFilename()).toBe("chip.rdl");
  },
  "File: Close": async (page, [key = ""]) => {
    await registerIn(page, "DMA0_CTRL").press("Enter");
    await press(page, key);
    await expect(page.getByRole("table", { name: "Fields" })).toHaveCount(0);
  },
  "File: Keys": async (page, [key = ""]) => {
    await press(page, key);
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
  await expect(groups).toHaveCount(5);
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
  await choose(page, "Keys");
  await expect(keysIn(page)).toBeFocused();
  await expect(keysIn(page).locator(".current")).toHaveText(/^Source/u);
  await page.getByRole("button", { name: "Close Esc" }).click();
  await expect(keysIn(page)).toHaveCount(0);
});

test("each key does what its label says, and no other key is in the list", async ({
  browser,
  browserName,
}) => {
  const first = await browser.newPage();
  await open(first, chip(8));
  await first.keyboard.press("?");
  const listed = await listedKeys(first);
  const other = browserName === "firefox" ? "File: Save" : "File: Download";
  const wanted = Object.keys(effects).filter((label) => label !== other);
  expect(listed.map(({ label }) => label).toSorted()).toEqual(wanted.toSorted());
  await first.close();
  await Promise.all(
    [0, 1, 2].map(async (lane) => {
      for (const { label, keys } of listed.filter((_, index) => index % 3 === lane)) {
        await test.step(label, async () => {
          // In another session, because this file would open with the edits of the key before.
          const page = await browser.newPage();
          await open(page, chip(8));
          await effects[label]?.(page, keys);
          await page.close();
        });
      }
    }),
  );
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
  await choose(page, "Keys");
  await expect(keysIn(page)).toBeFocused();
  const { width, top } = await keysIn(page).evaluate((view) => {
    const [box] = [view.getBoundingClientRect()];
    return { width: view.scrollWidth - view.clientWidth, top: box.top };
  });
  expect(width).toBe(0);
  expect(top).toBeGreaterThan(0);
  await page.keyboard.press("End");
  const last = keysIn(page).getByRole("listitem").last();
  await expect(last).toBeInViewport({ ratio: 1 });
});
