import { expect } from "@playwright/test";
import { box, chip, fieldIn, open, registerIn, test } from "./chip.ts";

const DEEP_FIELDS = Array.from(
  { length: 32 },
  (_, index) => `field { sw = rw; hw = r; } f_${index}[${index}:${index}] = 0;`,
).join("\n    ");

const SCROLL_MAP = chip(120)
  .replace(
    "  reg {\n    field { sw = rw; hw = r; } start[0:0] = 0x0;\n    field { sw = rw; hw = r; } mode[3:1] = 0x2;\n    field { sw = r; hw = w; } dma0_ctrl_value[31:16] = 0x0;\n  } DMA0_CTRL",
    `  reg {\n    ${DEEP_FIELDS}\n  } DMA0_CTRL`,
  )
  .replace(
    "  reg {\n    field { sw = rw; hw = r; } start[0:0] = 0x0;\n    field { sw = rw; hw = r; } mode[3:1] = 0x2;\n    field { sw = r; hw = w; } dma6_ctrl_value[31:16] = 0x0;\n  } DMA6_CTRL",
    `  reg {\n    ${DEEP_FIELDS}\n  } DMA6_CTRL`,
  );

const MEASUREMENT_MAP = `addrmap top {
  reg {
    field { sw = rw; hw = r; } bit0[0:0] = 0;
  } A @ 0x0;
  reg {
    field { sw = rw; hw = r; } bit0[0:0] = 0;
  } PERIPHERAL_DMA_CONTROL_STATUS @ 0x4;
  reg {
    field {
      name = "Alpha channel configuration";
      sw = rw;
      hw = r;
    } long_alpha_peripheral_field_identifier[7:0] = 0x1;
    field {
      sw = rw;
      hw = r;
    } long_beta_peripheral_field_identifier[15:8] = 0x2;
  } LONG_FIELDS @ 0x8;
};
`;

test("closing a scrolled tall register restores exact overview scroll without duplicate register controls", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, SCROLL_MAP);
  const viewport = page.locator("#registers");
  const target = registerIn(page, "DMA6_CTRL");

  // Park DMA6_CTRL near the middle of the overview viewport.
  await viewport.evaluate((el) => {
    el.scrollTop = 2100;
  });
  await expect(target).toBeInViewport({ ratio: 1 });
  const beforeScroll = await viewport.evaluate((el) => el.scrollTop);
  const beforeTop = await target.evaluate((el) => el.getBoundingClientRect().top);

  await target.press("Enter");
  await expect(page.getByRole("table", { name: "Fields" })).toBeVisible();
  await expect(page.locator("#registers")).toHaveCount(1);
  await expect(page.getByRole("button", { name: /^DMA/u })).toHaveCount(1);
  await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBe(0);

  // Scroll deep inside the 32-field detail view before closing.
  await viewport.evaluate((el) => {
    el.scrollTop = 600;
  });
  await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBeGreaterThan(400);

  await page.keyboard.press("Escape");
  await expect(page.getByRole("table", { name: "Fields" })).toHaveCount(0);
  await expect(target).toBeFocused();
  await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBe(beforeScroll);
  await expect.poll(() => target.evaluate((el) => el.getBoundingClientRect().top)).toBe(beforeTop);

  // Also verify closing a scrolled detail view back to scrollTop === 0.
  await page.keyboard.press("Home");
  await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBe(0);
  const first = registerIn(page, "DMA0_CTRL");
  await first.press("Enter");
  await expect(box(page, "Register name")).toHaveValue("DMA0_CTRL");
  await viewport.evaluate((el) => {
    el.scrollTop = 500;
  });
  await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBeGreaterThan(400);
  await page.keyboard.press("Escape");
  await expect(first).toBeFocused();
  await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBe(0);
});

for (const action of ["inline Add", "cleared Find"]) {
  test(`cancelling ${action} in a register preserves the overview position`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, chip(200));
    const viewport = page.locator("#registers");
    const target = registerIn(page, "DMA6_CTRL");
    await viewport.evaluate((el) => {
      el.scrollTop = 2100;
    });
    await expect(target).toBeInViewport({ ratio: 1 });
    await target.click();
    await expect(box(page, "Register name")).toHaveValue("DMA6_CTRL");

    if (action === "inline Add") {
      await page.keyboard.press("n");
      await expect(box(page, "New register name")).toBeFocused();
    } else {
      await page.keyboard.press("/");
      const find = box(page, "Find");
      await find.fill("DMA0");
      await expect(registerIn(page, "DMA0_CTRL")).toBeInViewport();
      await find.selectText();
      await find.press("Backspace");
      await expect(box(page, "Register name")).toHaveValue("DMA6_CTRL");
    }
    await page.keyboard.press("Escape");
    await expect(target).toBeFocused();
    await page.getByRole("button", { name: "Back to registers" }).click();
    await expect(target).toBeFocused();
    await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBe(2100);
  });
}

test("overview and field column shortening stay accurate across open/close and panel narrowing", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, MEASUREMENT_MAP);

  const longReg = registerIn(page, "PERIPHERAL_DMA_CONTROL_STATUS");
  await expect(longReg.locator(".name")).toHaveText("PERIPHERAL_DMA_CONTROL_STATUS");

  // Open a 1-character register, then close back to overview and verify the overview column width is preserved.
  await registerIn(page, "A").press("Enter");
  await expect(box(page, "Register name")).toHaveValue("A");
  await page.keyboard.press("Escape");
  await expect(longReg.locator(".name")).toHaveText("PERIPHERAL_DMA_CONTROL_STATUS");

  // Open the long-field register and verify shortening reacts to displayName split and Properties pane.
  await registerIn(page, "LONG_FIELDS").press("Enter");
  const alphaBox = fieldIn(page, "long_alpha_peripheral_field_identifier").locator("..");
  const betaBox = fieldIn(page, "long_beta_peripheral_field_identifier").locator("..");

  // At 1440px, the Field column is >= 260px so alpha shares space with its display name while beta gets the full column.
  await expect(alphaBox).toHaveAttribute("data-short", /…/u);
  await expect(betaBox).toHaveAttribute("data-short", "long_beta_peripheral_field_identifier");

  // Opening Properties narrows the Field column so beta also shortens to fit.
  await page.keyboard.press("p");
  await expect(page.getByRole("group", { name: "Field properties" })).toBeVisible();
  await expect(betaBox).toHaveAttribute("data-short", /…/u);
});

test("Find from a scrolled open register opens the hit at the top with its target field focused", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, SCROLL_MAP);
  const viewport = page.locator("#registers");
  await viewport.evaluate((el) => {
    el.scrollTop = 2100;
  });
  const sourceReg = registerIn(page, "DMA6_CTRL");
  await expect(sourceReg).toBeInViewport({ ratio: 1 });
  await sourceReg.press("Enter");
  await expect(page.getByRole("table", { name: "Fields" })).toBeVisible();
  await viewport.evaluate((el) => {
    el.scrollTop = 500;
  });

  await page.keyboard.press("/");
  await box(page, "Find").fill("DMA10_STATUS mode");
  await expect(registerIn(page, "DMA10_STATUS")).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("Enter");
  await expect(box(page, "Register name")).toHaveValue("DMA10_STATUS");
  await expect(fieldIn(page, "mode")).toBeFocused();
  await expect.poll(() => viewport.evaluate((el) => el.scrollTop)).toBe(0);
});
