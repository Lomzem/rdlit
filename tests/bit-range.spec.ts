import { expect, type Page } from "@playwright/test";
import { box, chip, fieldIn, open, openRecent, registerIn, test, textOf } from "./chip.ts";

async function show(page: Page) {
  await open(page, chip(1));
  await registerIn(page, "DMA0_CTRL").press("Enter");
  return box(page, "mode bits");
}

test("typed bits and steps apply together and undo restores the original declaration", async ({
  page,
}) => {
  const bits = await show(page);
  await bits.fill("7:4");
  await page.getByRole("button", { name: "mode bit range" }).click();
  const dialog = page.getByRole("dialog");
  const msb = dialog.getByRole("spinbutton", { name: "MSB" });
  await expect(msb).toHaveValue("7");
  await expect(msb).toBeFocused();
  await dialog.getByRole("button", { name: "Increase MSB" }).click();
  await dialog.getByRole("spinbutton", { name: "LSB" }).fill("3");
  await expect(dialog.getByRole("status")).toContainText("6 bits");
  await dialog.getByRole("button", { name: "Apply" }).click();
  await expect(bits).toBeFocused();
  await expect(bits).toHaveValue("8:3");
  await expect.poll(() => textOf(page)).toBe(chip(1).replace("mode[3:1]", "mode[8:3]"));
  await page.keyboard.press("Control+z");
  await expect(bits).toHaveValue("3:1");
  expect(await textOf(page)).toBe(chip(1));
});

for (const [editor, sw] of [
  ["range dialog", "w"],
  ["inline box", "w1"],
] as const) {
  test(`the ${editor} can grow a read-clear field over sw = ${sw} with a write effect`, async ({
    page,
  }) => {
    const text = `addrmap top {
  reg {
    field { sw = r; onread = rclr; hw = w; } RD[7:0] = 0;
    field { sw = ${sw}; onwrite = woclr; hw = r; } WR[7:0] = 0;
    field { sw = rw; onwrite = woclr; hw = r; } BOTH[16:16] = 0;
  } CTRL @ 0x0;
};
`;
    await open(page, text);
    await registerIn(page, "CTRL").click();
    const bits = box(page, "RD bits");
    if (editor === "range dialog") {
      await bits.press("Alt+ArrowDown");
      const dialog = page.getByRole("dialog");
      const msb = dialog.getByRole("spinbutton", { name: "MSB" });
      await msb.fill("16");
      await expect(dialog.getByRole("alert")).toHaveText("Overlaps BOTH");
      await msb.fill("15");
      await expect(dialog.getByRole("button", { name: "Apply" })).toBeEnabled();
      await msb.press("Enter");
    } else {
      await bits.fill("15:0");
      await bits.press("Enter");
      await expect(bits).not.toHaveAttribute("aria-invalid", "true");
    }
    await expect.poll(() => textOf(page)).toBe(text.replace("RD[7:0]", "RD[15:0]"));
    await page.keyboard.press("Control+z");
    await expect(bits).toHaveValue("7:0");
    expect(await textOf(page)).toBe(text);
  });
}

test("the range checks the draft and Escape and Cancel leave the source untouched", async ({
  page,
}) => {
  const bits = await show(page);
  await bits.press("Alt+ArrowDown");
  const dialog = page.getByRole("dialog");
  const msb = dialog.getByRole("spinbutton", { name: "MSB" });
  const apply = dialog.getByRole("button", { name: "Apply" });
  await msb.fill("-1");
  await expect(dialog.getByRole("alert")).toHaveText("Min bit 0");
  await msb.fill("");
  await expect(apply).toBeDisabled();
  await msb.fill("32");
  await expect(dialog.getByRole("alert")).toHaveText("Max bit 31");
  await expect(apply).toBeDisabled();
  await msb.fill("16");
  await expect(dialog.getByRole("alert")).toHaveText("Overlaps dma0_ctrl_value");
  await msb.press("Enter");
  await expect(msb).toBeFocused();
  await msb.fill("1");
  await expect(dialog.getByRole("alert")).toContainText("Reset exceeds");
  await msb.fill("7");
  await expect(apply).toBeEnabled();
  await msb.press("Escape");
  await expect(bits).toBeFocused();
  await expect(bits).toHaveValue("3:1");
  await bits.press("Alt+ArrowDown");
  await msb.press("ArrowUp");
  await expect(msb).toHaveValue("4");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(bits).toBeFocused();
  await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();
  expect(await textOf(page)).toBe(chip(1));
});

test.describe("on a narrow touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 568 } });

  test("a single bit can grow in either direction", async ({ page }) => {
    const text = "addrmap top { reg { field { sw = rw; hw = r; } N[15:15]; } R; };\n";
    await open(page, text);
    await registerIn(page, "R").tap();
    await page.getByRole("button", { name: "N bit range" }).tap();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeInViewport({ ratio: 1 });
    await expect(dialog.getByRole("status")).toHaveText("1 bit");
    const client = await page.context().newCDPSession(page);
    for (const [end, offset] of [
      ["MSB", -60],
      ["LSB", 60],
    ] as const) {
      const handle = dialog.getByRole("slider", { name: end });
      const place = await handle.boundingBox();
      if (!place) throw new Error("Missing slider");
      const x = place.x + place.width / 2 + 4;
      const y = place.y + place.height / 2;
      await client.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x, y }],
      });
      await client.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x: x + offset, y }],
      });
      await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      const bit = Number(await handle.inputValue());
      if (end === "MSB") expect(bit).toBeGreaterThan(15);
      else expect(bit).toBeLessThan(15);
      await expect(dialog.getByRole("spinbutton", { name: end })).toHaveValue(String(bit));
    }
    await dialog.getByRole("button", { name: "Cancel" }).tap();
    expect(await textOf(page)).toBe(text);
  });
});

test("the keyboard edits a wide msb0 register in source order", async ({ page }) => {
  const text =
    "addrmap top { msb0; reg { regwidth = 128; field { sw = rw; hw = r; } W[64:95]; } R; };\n";
  await open(page, text);
  await registerIn(page, "R").click();
  const bits = box(page, "W bits");
  await bits.press("Alt+ArrowDown");
  const dialog = page.getByRole("dialog");
  const msb = dialog.getByRole("slider", { name: "MSB" });
  const lsb = dialog.getByRole("slider", { name: "LSB" });
  await expect(msb).toHaveValue("64");
  await msb.press("ArrowLeft");
  await expect(dialog.getByRole("spinbutton", { name: "MSB" })).toHaveValue("63");
  await lsb.press("End");
  await expect(dialog.getByRole("status")).toHaveText("65 bits");
  await lsb.press("Enter");
  await expect(bits).toBeFocused();
  await expect.poll(() => textOf(page)).toBe(text.replace("64:95", "63:127"));
});

async function findRange(page: Page) {
  await page.keyboard.press("Control+k");
  await page.keyboard.type("bit range");
  await expect(page.getByRole("combobox", { name: "Commands" })).toHaveValue("bit range");
  return page.getByRole("option", { name: "Bit range" });
}

test("Commands opens Bit range only for a selected field and keeps its bits draft", async ({
  page,
}) => {
  const bits = await show(page);
  await expect(await findRange(page)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.keyboard.press("/");
  await page.keyboard.type("mode");
  await page.keyboard.press("Enter");
  await expect(await findRange(page)).toContainText("Alt ↓");
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "mode bit range" });
  const msb = dialog.getByRole("spinbutton", { name: "MSB" });
  await expect(msb).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(bits).toBeFocused();
  await page.keyboard.type("7:4");
  await findRange(page);
  await page.keyboard.press("Enter");
  await expect(msb).toHaveValue("7");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(bits).toHaveValue("8:4");
  await page.keyboard.press("Control+z");
  await expect(bits).toHaveValue("3:1");
});

test("a read-only field has no Bit range command", async ({ page: writer, context }) => {
  await open(writer, chip(1));
  const page = await context.newPage();
  await openRecent(page);
  await expect(page.getByRole("button", { name: "Take over" })).toBeVisible();
  await registerIn(page, "DMA0_CTRL").press("Enter");
  await fieldIn(page, "mode").focus();
  await expect(page.getByRole("row", { name: /mode/u })).toHaveAttribute("aria-current", "true");
  await expect(await findRange(page)).toHaveCount(0);
});
