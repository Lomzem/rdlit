import { expect, type Page } from "@playwright/test";
import { box, hold, open, registerIn, strip, test, textOf } from "./chip.ts";

const FIELD = "field { sw = rw; hw = r; }";

/** Two uses of one type, and registers without an address behind them. */
const TEXT = `reg port_t { ${FIELD} mode[4] = 0x1; ${FIELD} rate[4] = 0x2; };
addrmap top {
  regfile { port_t CFG; port_t STAT; } PORT @ 0x0;
  regfile { reg { ${FIELD} depth[8] = 0x5; } LEVEL; } FIFO;
  reg { ${FIELD} run; ${FIELD} stop; } CTRL;
  reg { ${FIELD} load[16]; } LOAD;
};
`;

/** The label at the box that says what an edit moves. */
function labelIn(page: Page, text: string) {
  return page.locator(".label", { hasText: text });
}

/** The text that the page shows, where a line ends with CR if the file has them. */
async function linesOf(page: Page) {
  return (await textOf(page)).replaceAll("\r", "");
}

/** Runs an edit, looks at the text, and takes the edit back with one step. */
async function expectOneStep(page: Page, before: string, after: string, step: () => Promise<void>) {
  await step();
  await expect.poll(() => linesOf(page)).toBe(after);
  await page.keyboard.press("Control+z");
  await expect.poll(() => linesOf(page)).toBe(before);
}

for (const width of [390, 1440]) {
  test.describe(`at ${width} px`, () => {
    test.use({ viewport: { width, height: 900 } });

    test("an address comes and goes, and the label tells before Enter what follows it", async ({
      page,
    }) => {
      await open(page, TEXT.replaceAll("\n", "\r\n"));
      await registerIn(page, "CTRL").click();
      const fields = page.getByRole("table", { name: "Fields" });
      await expect(fields).toBeVisible();
      const place = await fields.boundingBox();
      await box(page, "Address").fill("20");
      const label = labelIn(page, "0x0000_0020");
      await expect(label).toHaveText(/0x0000_0020\s*\+ LOAD/u);
      await expect(label).toBeInViewport({ ratio: 1 });
      expect(await fields.boundingBox()).toEqual(place);
      const placed = TEXT.replace("CTRL;", "CTRL @ 0x20;");
      await expectOneStep(page, TEXT, placed, () => page.keyboard.press("Enter"));

      await page.keyboard.press("Control+Shift+z");
      await expect.poll(() => linesOf(page)).toBe(placed);
      await registerIn(page, "CTRL").click();
      await box(page, "Address").fill("");
      await expect(labelIn(page, "+ LOAD")).toContainText("0x0000_000C");
      await expectOneStep(page, placed, TEXT, () => page.keyboard.press("Enter"));
    });

    test("bits of a shared type name the next field and the other uses", async ({ page }) => {
      await open(page, TEXT.replaceAll("\n", "\r\n"));
      await registerIn(page, "CFG").click();
      await box(page, "mode bits").fill("5:0");
      await expect(labelIn(page, "+ rate")).toBeInViewport({
        ratio: 1,
      });
      await expect(strip(page)).toContainText("port_t × 2");
      const wider = TEXT.replace("mode[4]", "mode[6]");
      await expectOneStep(page, TEXT, wider, () => page.keyboard.press("Enter"));
    });

    test("an empty reset leaves the text without one", async ({ page }) => {
      await open(page, TEXT.replaceAll("\n", "\r\n"));
      await registerIn(page, "CFG").click();
      await box(page, "mode reset").fill("");
      await expect(strip(page)).toContainText("port_t × 2");
      const without = TEXT.replace("mode[4] = 0x1", "mode[4]");
      await expectOneStep(page, TEXT, without, () => page.keyboard.press("Enter"));
    });

    test("N adds a register that moves nothing, or tells what it moves", async ({ page }) => {
      await open(page, TEXT.replaceAll("\n", "\r\n"));
      await registerIn(page, "CTRL").focus();
      await page.keyboard.press("n");
      await expect(box(page, "New address")).toHaveValue("0x0000_0014");
      await expect(
        page.getByRole("form", { name: "Add register" }).getByRole("status"),
      ).toHaveCount(0);
      await page.keyboard.type("IRQ");
      await page.keyboard.press("Enter");
      await expect(registerIn(page, "IRQ")).toHaveAttribute("aria-expanded", "true");
      await expect(box(page, "Register name")).toHaveValue("IRQ");
      const added = await linesOf(page);
      expect(added.slice(0, TEXT.length - 3)).toBe(TEXT.slice(0, -3));
      expect(added).toMatch(/\} LOAD;\n {2}reg \{[^@]*\} IRQ @ 0x14;\n\};\n$/u);
      await page.keyboard.press("Control+z");
      await expect.poll(() => linesOf(page)).toBe(TEXT);
      // Its address would stop the folder from growing.
      await expect(registerIn(page, "IRQ")).toHaveCount(0);

      await registerIn(page, "LEVEL").focus();
      await page.keyboard.press("n");
      await expect(
        page.getByRole("form", { name: "Add register" }).getByRole("status"),
      ).toContainText("+ CTRL, LOAD");
    });
  });
}

test("the pointer adds a register from a visible control on the target row", async ({ page }) => {
  await open(page, TEXT);
  const add = page.getByRole("button", { name: "Add register after CTRL" });
  const register = registerIn(page, "CTRL");
  await register.press("Enter");
  await expect(page.getByRole("button", { name: "+ Field" })).toBeVisible();
  await expect(add).toBeHidden();
  await register.press("Escape");
  await register.hover();
  await expect(add).toBeVisible();
  await add.click();
  await expect(box(page, "New address")).toHaveValue("0x0000_0014");
});

test.describe("with a finger", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("a long touch leads to a register after the chosen one", async ({ page }) => {
    await open(page, TEXT);
    await hold(page, "CTRL");
    const chosen = page.getByRole("button", { name: "Select CTRL" });
    const mark = await chosen.evaluate((el) => el.getBoundingClientRect().top);
    expect(mark).toBeGreaterThanOrEqual(
      await registerIn(page, "CTRL").evaluate((el) => el.getBoundingClientRect().top),
    );
    await page.getByRole("button", { name: "+ After" }).tap();
    await expect(box(page, "New address")).toHaveValue("0x0000_0014");
  });
});
