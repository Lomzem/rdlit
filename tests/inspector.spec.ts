import { expect, type Page } from "@playwright/test";
import { box, open, registerIn, strip, test, textOf } from "./chip.ts";

const SPLIT_BRAIN = `addrmap top {
  reg {
    field { sw = w; hw = r; reset = 0x0; } FIELD_0[0:0];
    field { sw = rw; hw = r; reset = 0x0; } FIELD_1[1:1];
  } foo @ 0x0;
  reg {
    field { sw = rw; hw = r; reset = 0x0; } NEXT_F[7:0];
  } NEXT @ 0x4;
};
`;

const MULTI_FIELDS = `addrmap top {
  reg {
    field { sw = w; hw = r; reset = 0x0; } FIELD_0[0:0];
    field { sw = rw; hw = r; reset = 0x0; } FIELD_1[1:1];
  } R2 @ 0x0;
  reg {
    field { sw = rw; hw = r; reset = 0x0; } AFTER_R2[7:0];
  } NEXT2 @ 0x4;
  reg {
    field { sw = w; hw = r; reset = 0x0; } F0[0:0];
    field { sw = rw; hw = r; reset = 0x0; } F1[1:1];
    field { sw = rw; hw = r; reset = 0x4; } PRESCALE[15:8];
    field { sw = rw; hw = r; reset = 0x0; } IRQ_MASK[23:16];
    field { sw = rw; hw = r; reset = 0x2; } MODE[27:24];
    field { sw = rw; hw = r; reset = 0x1; } CTRL_EN[31:31];
  } R6 @ 0x8;
  reg {
    field { sw = rw; hw = r; reset = 0x0; } AFTER_R6[7:0];
  } NEXT6 @ 0xC;
};
`;

const LONG_FIELD = "A_VERY_LONG_PERIPHERAL_CONFIGURATION_FIELD_NAME_50";
const LONG_FIELD_TEXT = `addrmap top {
  reg {
    field { sw = rw; hw = r; onread = rclr; onwrite = woclr; } ${LONG_FIELD}[7:0] = 0x1;
    field { sw = rw; hw = r; } SHORT[15:8] = 0x2;
  } CFG @ 0x0;
};
`;

function clippedIn(page: Page) {
  return page.locator("[data-panel]").evaluate((element) => {
    const right = element.getBoundingClientRect().right;
    const parts = [...element.querySelectorAll<HTMLElement>("button, .line > span:first-child")];
    return parts
      .filter((part) => {
        const boxRect = part.getBoundingClientRect();
        return boxRect.x + boxRect.width > right + 0.5;
      })
      .map((part) => part.textContent.trim());
  });
}

async function assertFlushWithNext(page: Page, nextRegister: string) {
  const { formBottom, nextTop, overflow } = await page.evaluate((nextName) => {
    const form = document.querySelector<HTMLElement>(".form");
    const nextButton = [...document.querySelectorAll<HTMLElement>("button[id^=register-]")].find(
      (button) => button.getAttribute("aria-label")?.startsWith(`${nextName},`),
    );
    const nextSection = nextButton?.closest("section");
    if (!form || !nextSection) {
      return { formBottom: NaN, nextTop: NaN, overflow: NaN };
    }
    const formRect = form.getBoundingClientRect();
    const nextRect = nextSection.getBoundingClientRect();
    return {
      formBottom: formRect.bottom,
      nextTop: nextRect.top,
      overflow: form.scrollHeight - form.clientHeight,
    };
  }, nextRegister);
  expect(overflow).toBeLessThanOrEqual(1);
  expect(Math.abs(formBottom - nextTop)).toBeLessThanOrEqual(1.5);
}

test("clicking another field while EnumForm is open leaves cleanly with zero split-brain", async ({
  page,
}) => {
  await open(page, SPLIT_BRAIN);
  await registerIn(page, "foo").click();
  await box(page, "FIELD_1 name").click();
  await page.getByRole("button", { name: "Properties", exact: true }).click();
  const panel = page.getByRole("group", { name: "Field properties" });
  await expect(panel.locator("button[aria-current=true]")).toHaveText("FIELD_1");
  await expect(strip(page)).toContainText("Mask 0x00000002");

  // Complete enum draft -> clicking FIELD_0 Reset commits enum and switches Inspector to FIELD_0.
  await page.getByRole("button", { name: /^encode/u }).click();
  await page.getByRole("menuitem", { name: "New enum", exact: true }).click();
  await box(page, "Enum name").fill("foo_e");
  await box(page, "Value 0 name").fill("f");
  await box(page, "Value 1 name").fill("b");

  await box(page, "FIELD_0 reset").click();
  await expect(page.getByRole("group", { name: "Enum" })).toHaveCount(0);
  await expect(panel.locator("button[aria-current=true]")).toHaveText("FIELD_0");
  await expect(page.locator("[data-row='1']")).toHaveAttribute("aria-current", "true");
  await expect(strip(page)).toContainText("Mask 0x00000001");
  await expect.poll(() => textOf(page)).toContain("enum foo_e");

  // Incomplete enum draft -> clicking FIELD_1 Reset drops enum cleanly and retargets FIELD_1.
  await page.getByRole("button", { name: /^encode/u }).click();
  await page.getByRole("menuitem", { name: "New enum", exact: true }).click();
  await box(page, "Value 0 name").fill("only_one");
  await box(page, "FIELD_1 reset").click();
  await expect(page.getByRole("group", { name: "Enum" })).toHaveCount(0);
  await expect(panel.locator("button[aria-current=true]")).toHaveText("FIELD_1");
  await expect(page.locator("[data-row='0']")).toHaveAttribute("aria-current", "true");
  await expect(strip(page)).toContainText("Mask 0x00000002");
});

for (const width of [1440, 1100, 390]) {
  test.describe(`virtual-list height and scope tabs at ${width} px`, () => {
    test.use({ viewport: { width, height: 900 } });

    test("2-field and 6-field registers match frame.ts height with zero overlap in all modes", async ({
      page,
    }) => {
      await open(page, MULTI_FIELDS);

      for (const [reg, field, next] of [
        ["R2", "FIELD_1", "NEXT2"],
        ["R6", "MODE", "NEXT6"],
      ] as const) {
        await registerIn(page, reg).click();
        await assertFlushWithNext(page, next);

        await box(page, `${field} name`).click();
        await page.getByRole("button", { name: "Properties", exact: true }).click();
        await expect(page.getByRole("group", { name: "Field properties" })).toBeVisible();
        await assertFlushWithNext(page, next);

        // Switch scope tab in place to Register and back to Field with zero table jump.
        const entriesBefore = await page.locator(".entries").boundingBox();
        await page.getByRole("button", { name: "Register properties" }).click();
        await expect(page.getByRole("group", { name: "Register properties" })).toBeVisible();
        const entriesReg = await page.locator(".entries").boundingBox();
        expect(entriesReg?.y).toBe(entriesBefore?.y);
        expect(entriesReg?.height).toBe(entriesBefore?.height);
        await assertFlushWithNext(page, next);

        await page.locator("[data-panel] .field-scope").click();
        await expect(page.getByRole("group", { name: "Field properties" })).toBeVisible();
        const entriesBack = await page.locator(".entries").boundingBox();
        expect(entriesBack?.y).toBe(entriesBefore?.y);
        expect(entriesBack?.height).toBe(entriesBefore?.height);
        await assertFlushWithNext(page, next);

        // Open Enum mode and verify exact height match.
        await page.getByRole("button", { name: /^encode/u }).click();
        await page.getByRole("menuitem", { name: "New enum", exact: true }).click();
        await expect(page.getByRole("group", { name: "Enum" })).toBeVisible();
        await assertFlushWithNext(page, next);

        await page.keyboard.press("Escape");
        await page.keyboard.press("Escape");
        await assertFlushWithNext(page, next);
      }
    });

    test("50-char field name and active onread/onwrite clip nothing and keep Close fixed", async ({
      page,
    }) => {
      await open(page, LONG_FIELD_TEXT);
      await registerIn(page, "CFG").click();

      await box(page, "SHORT name").click();
      await page.getByRole("button", { name: "Properties", exact: true }).click();
      const panel = page.locator("[data-panel]");
      const close = panel.getByRole("button", { name: "Close" });
      const shortClose = await close.boundingBox();

      await box(page, `${LONG_FIELD} name`).click();
      const fieldTab = panel.locator(".field-scope");
      await expect(fieldTab).toHaveAttribute("title", LONG_FIELD);
      await expect(fieldTab).toHaveCSS("text-overflow", "ellipsis");

      const longClose = await close.boundingBox();
      expect(longClose?.x).toBe(shortClose?.x);
      expect(longClose?.width).toBe(shortClose?.width);
      expect(await clippedIn(page)).toEqual([]);
    });
  });
}
