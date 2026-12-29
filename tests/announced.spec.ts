import { expect, type Locator, type Page } from "@playwright/test";
import { box, open, registerIn, strip, test, textOf } from "./chip.ts";

const FIELD = "field { sw = rw; hw = r; }";
const long = (name: string) => `VERY_LONG_${name}_IMPLICIT`;
const NAMES = ["SECOND", "THIRD", "FOURTH"].map(long);
/** Every field and register after the first one has its place from the one before. */
const TEXT = `reg port_t {
  ${FIELD} FIRST[4] = 0x1;
  ${NAMES.map((name) => `${FIELD} ${name}[4];`).join("\n  ")}
};
addrmap top {
  regfile { port_t CFG; port_t STAT; } PORT @ 0x0;
  port_t CTRL;
  ${NAMES.map((name) => `port_t ${name};`).join("\n  ")}
};
`;
const ARRAY = `reg r_t { ${FIELD} F[8]; };
addrmap top {
  regfile { r_t A; r_t B; } G[4];
  r_t Z;
};
`;

test("the phone shows the full count of shared registers beside an error", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await open(
    page,
    `regfile timer_rf { reg { ${FIELD} en; } CTRL; };
    addrmap top { timer_rf T0 @ 0x0; timer_rf T1 @ 0x100; };`,
  );
  await registerIn(page, "CTRL").first().press("n");
  await box(page, "New register name").fill("CTRL");
  await page.keyboard.press("Enter");
  const add = page.getByRole("form", { name: "Add register" });
  await expect(add.getByRole("alert")).toBeInViewport();
  const use = add.getByText("timer_rf × 2", { exact: true });
  await expect(use).toBeVisible();
  expect((await lettersOf(use)).right).toBeLessThanOrEqual((await edgesOf(use)).right + 1);
});

async function edgesOf(element: Locator) {
  const { x, y, width, height } = (await element.boundingBox()) ?? {
    x: NaN,
    y: NaN,
    width: NaN,
    height: NaN,
  };
  return { left: x, top: y, right: x + width, bottom: y + height };
}

/** The letters of a heading, without the space around them. */
function lettersOf(element: Locator) {
  return element.evaluate((heading) => {
    const range = document.createRange();
    range.selectNodeContents(heading);
    const { left, top, right, bottom } = range.getBoundingClientRect();
    return { left, top, right, bottom };
  });
}

/** The texts of the map that this element covers only in part. */
function cutBy(element: Locator) {
  return element.evaluate((cover) => {
    const band = cover.getBoundingClientRect();
    const main = document.querySelector("main") ?? document.body;
    const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
    const cut: string[] = [];
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      const parent = text.parentElement;
      const isShown = parent?.checkVisibility({ opacityProperty: true }) === true;
      if (!isShown || cover.contains(text) || text.textContent?.trim() === "") continue;
      const range = document.createRange();
      range.selectNodeContents(text);
      const { left, top, right, bottom } = range.getBoundingClientRect();
      const isBeside = left >= band.right || right <= band.left;
      const isApart = isBeside || top >= band.bottom || bottom <= band.top;
      // The lines of a text are higher than its letters.
      const isInside = left >= band.left && right <= band.right && top >= band.top - 2;
      if (!isApart && !(isInside && bottom <= band.bottom + 2)) cut.push(text.textContent ?? "");
    }
    return cut;
  });
}

/** The space between each software access code and the hardware one behind it. */
function gapsOf(page: Page) {
  return page.locator("[data-field-row]").evaluateAll((rows) => {
    const pen = document.createElement("canvas").getContext("2d");
    const placeOf = (row: Element, key: string) => {
      const list = row.querySelector<HTMLSelectElement>(`[data-key="${key}"]`);
      if (!list || !pen) return { left: NaN, right: NaN };
      const { font, paddingLeft } = getComputedStyle(list);
      pen.font = font;
      const left = list.getBoundingClientRect().left + Number.parseFloat(paddingLeft);
      return { left, right: left + pen.measureText(list.value).width };
    };
    return rows.map((row) => placeOf(row, "hardware").left - placeOf(row, "software").right);
  });
}

/** The line about the other things that change. It starts with a plus sign. */
function others(page: Page, place: string) {
  return page.locator(`${place} .others > span`, { hasText: /^\s*\+ / });
}

const SIZES = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
];

for (const viewport of [...SIZES, { width: 1100, height: 900 }]) {
  test(`a refusal cuts no text around it at ${viewport.width} pixels`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await open(page, TEXT.replace("} PORT @", "} PORT[2] @"));
    for (const name of ["CFG", "STAT", "CTRL", NAMES[0] ?? ""]) {
      await registerIn(page, name).first().click();
      await box(page, "Address").fill("3");
      const band = page.locator(".band");
      await expect(band).toContainText("Align to 4 bytes");
      expect(await cutBy(band)).toEqual([]);
      await page.keyboard.press("Escape");
    }
  });

  test(`a refusal leaves the ruler free at ${viewport.width} pixels`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await open(page, ARRAY.replace("regfile { r_t A; r_t B; } G[4];", "r_t A; r_t B;"));
    await registerIn(page, "A").click();
    await box(page, "Address").fill("3");
    const band = await edgesOf(page.locator(".band"));
    const ruler = await edgesOf(page.locator(".ruler").first());
    expect(band.top).toBeGreaterThanOrEqual(ruler.bottom);
    expect(band.bottom).toBeLessThanOrEqual((await edgesOf(box(page, "Address"))).top);
  });

  test(`no access code touches the next one at ${viewport.width} pixels`, async ({ page }) => {
    const effects = "onread = rclr; onwrite = woset;";
    const fields = `field { sw = rw; hw = r; ${effects} } F; field { sw = rw1; hw = rw; ${effects} } G;`;
    await page.setViewportSize(viewport);
    for (const width of [32, 64]) {
      await open(page, `addrmap top { reg { regwidth = ${width}; ${fields} } A; };`);
      await registerIn(page, "A").click();
      await expect(page.locator("[data-field-row]")).toHaveCount(2);
      for (const gap of await gapsOf(page)) expect(gap).toBeGreaterThanOrEqual(4);
    }
  });
}

for (const viewport of SIZES) {
  const { width } = viewport;
  test.describe(`names at ${width} pixels`, () => {
    test.use({ viewport });

    test("the names in the properties cover no button and move no Close", async ({ page }) => {
      await open(page, TEXT);
      await registerIn(page, "CFG").click();
      const panel = page.getByRole("group", { name: "Field properties" });
      const close = panel.getByRole("button", { name: "Close" });
      const show = async (field: string) => {
        await box(page, `${field} name`).focus();
        await page.getByRole("button", { name: "Properties", exact: true }).click();
        await expect(panel).toBeVisible();
      };
      // Nothing moves without the last field.
      await show(NAMES[2] ?? "");
      await expect(others(page, "[data-panel]")).toHaveCount(0);
      const place = await edgesOf(close);
      await close.click();

      await show("FIRST");
      const line = others(page, "[data-panel]");
      await expect
        .poll(async () => (await line.getAttribute("title")) ?? (await line.textContent())?.trim())
        .toBe(`+ ${NAMES[0]}, ${NAMES[1]}, 1 more`);
      const [announced, all, last] = [
        await edgesOf(line),
        await edgesOf(panel),
        await edgesOf(close),
      ];
      expect(last.right).toBe(place.right);
      expect(last.right).toBeLessThanOrEqual(all.right);
      expect(announced.right).toBeLessThanOrEqual(all.right);
      expect(announced.bottom).toBeLessThanOrEqual(all.bottom);
      for (const button of await panel.getByRole("button").all()) {
        const { left, right, top, bottom } = await edgesOf(button);
        const isBeside = right <= announced.left || left >= announced.right;
        expect(isBeside || bottom <= announced.top || top >= announced.bottom).toBe(true);
      }
      await close.click();
      await expect(panel).toHaveCount(0);
    });

    const labels = [
      ["the names", "40", /0x0000_0040\s+\+ VERY_/u],
      ["a refusal", "41", /Align to 4 bytes/u],
    ] as const;
    for (const [what, address, label] of labels) {
      test(`${what} at a new address cover the whole heading above it`, async ({ page }) => {
        await open(page, TEXT);
        await registerIn(page, "CTRL").click();
        const row = await edgesOf(registerIn(page, "CTRL"));
        await box(page, "Address").fill(address);
        const line = page.locator(".band");
        await expect(line).toContainText(label);
        const [band, heading] = [
          await edgesOf(line),
          await lettersOf(page.getByRole("heading", { name: "top" })),
        ];
        expect(await edgesOf(registerIn(page, "CTRL"))).toEqual(row);
        expect(band.left).toBeLessThanOrEqual(heading.left);
        expect(band.top).toBeLessThanOrEqual(heading.top);
        expect(band.bottom).toBeGreaterThanOrEqual(heading.bottom);
        expect(band.right).toBeLessThanOrEqual(width);
      });
    }

    test("the names at new bits stand in the row of the field", async ({ page }) => {
      await open(page, TEXT);
      await registerIn(page, "CFG").click();
      await box(page, "FIRST bits").fill("5:0");
      const line = page.locator(".label.bits");
      await expect(line).toContainText("+ ");
      const [label, bits, name, access] = [
        await edgesOf(line),
        await edgesOf(box(page, "FIRST bits")),
        await edgesOf(box(page, `${NAMES[0]} name`)),
        await edgesOf(page.getByRole("combobox", { name: "FIRST sw" })),
      ];
      expect(label.left).toBeGreaterThanOrEqual(bits.right);
      expect(label.right).toBeLessThanOrEqual(access.left);
      expect(label.top).toBeGreaterThanOrEqual(name.bottom);
    });
  });

  test.describe(`addresses at ${width} pixels`, () => {
    test.use({ viewport });

    test("a register in an open element gets the typed address, or a reason", async ({ page }) => {
      await open(page, ARRAY);
      await page.getByRole("button", { name: "G [2]" }).click();
      await registerIn(page, "B").click();
      await expect(box(page, "Address")).toHaveValue("0x0000_0014");
      // Each more byte in B makes all elements longer.
      await box(page, "Address").fill("0x1C");
      await page.keyboard.press("Enter");
      const reason = await page.getByText(/^\s*(Next|Min) 0x/u).textContent();
      const next = /0x\S+/u.exec(reason ?? "")?.[0] ?? "";
      expect(await textOf(page)).toBe(ARRAY);
      await box(page, "Address").fill(next);
      await page.keyboard.press("Enter");
      await expect(registerIn(page, "B")).toHaveAccessibleName(new RegExp(`^B, ${next}`, "u"));
      expect(await textOf(page)).toContain("r_t B @");
    });

    test("a new register has the address that its box offers in an open element", async ({
      page,
    }) => {
      await open(page, ARRAY);
      await page.getByRole("button", { name: "G [2]" }).click();
      await registerIn(page, "B").focus();
      await page.keyboard.press("n");
      const offer = await box(page, "New address").inputValue();
      await box(page, "New register name").fill("NEW");
      await page.keyboard.press("Enter");
      await expect(registerIn(page, "NEW")).toHaveAccessibleName(new RegExp(`^NEW, ${offer}`, "u"));
    });

    test("a new register at the end of a long map comes into view", async ({ page }) => {
      const registers = Array.from(
        { length: 60 },
        (_, index) => `  reg { ${FIELD} f; } R${index};`,
      );
      await open(page, `addrmap top {\n${registers.join("\n")}\n};\n`);
      await registerIn(page, "R0").focus();
      if (width > 720) await page.getByRole("button", { name: "Add register after R0" }).click();
      else await page.keyboard.press("n");
      await expect(box(page, "New register name")).toBeFocused();
      await page.keyboard.press("Enter");
      const added = registerIn(page, "REG_60");
      await expect(added).toBeInViewport({ ratio: 1 });
      await expect(added).toHaveAttribute("aria-expanded", "true");
      await expect(box(page, "Register name")).toHaveValue("REG_60");
      const { bottom } = await edgesOf(added);
      expect(bottom).toBeLessThanOrEqual((await edgesOf(strip(page))).top);
    });
  });
}
