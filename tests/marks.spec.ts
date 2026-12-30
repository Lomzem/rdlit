import { expect, type Page } from "@playwright/test";
import {
  box as fieldInput,
  chip,
  dropFile,
  editor,
  expectFieldRow,
  fileIn,
  open,
  registerIn,
  start,
  strip as mapStrip,
  test,
} from "./chip.ts";

const REGISTER = "reg { field { sw = rw; } value[8]; }";

/** The registers that the map draws as the ones with an error. */
function broken(page: Page) {
  return page
    .locator("[data-node]:has(.broken)")
    .evaluateAll((rows) => rows.map((row) => row.querySelector(".name")?.textContent.trim()));
}

test.describe("an error marks the registers that it belongs to", () => {
  for (const { fault, end, message } of [
    { fault: "covers another one", end: "NEW @ 0x0;", message: "overlap" },
    { fault: "has no end", end: "NEW\n", message: "Missing ;" },
  ]) {
    test(`a new register that ${fault} marks no sound one`, async ({ page }) => {
      await open(page, `addrmap top {\n${REGISTER} A;\n${REGISTER} B;\n};`);
      await registerIn(page, "B").focus();
      await page.keyboard.press("Control+e");
      await page.keyboard.type(`${REGISTER} ${end}`);
      await expect(page.locator("[role=status]").filter({ hasText: message })).toBeVisible();
      expect(await broken(page)).toEqual([]);
    });
  }

  test("a shared type marks each of its uses", async ({ page }) => {
    const type = `reg shared_t {\nfield { sw = rw; } value[8];\n};`;
    await open(page, `${type}\naddrmap top { shared_t A; ${REGISTER} B; shared_t C; };`);
    await registerIn(page, "A").focus();
    await page.keyboard.press("Control+e");
    await editor(page).getByText("field { sw = rw; } value[8];").first().click();
    await page.keyboard.press("End");
    await page.keyboard.press("Backspace");
    await expect.poll(() => broken(page)).toEqual(["A", "C"]);
  });
});

test("a new file ignores blank paste and maps the next paste even with an error", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await start(page);
  await page.getByRole("button", { name: "New" }).click();
  await expect(page.getByRole("button", { name: "+ Register", exact: true })).toBeVisible();
  await page.evaluate(() => navigator.clipboard.writeText(" \t\n"));
  await page.keyboard.press("Control+v");
  await expect(fileIn(page)).toHaveAccessibleName("new.rdl");
  await page.evaluate(
    (text) => navigator.clipboard.writeText(text),
    `addrmap top { ${REGISTER} GOOD; reg { field { sw = rx; } on; } BAD; };`,
  );
  await page.keyboard.press("Control+v");
  await expect(fileIn(page)).toHaveAccessibleName("new.rdl, unsaved");
  await expect(editor(page)).toHaveCount(0);
  await expect(page.locator("[role=status]").filter({ hasText: "rx" })).toBeVisible();
  await expect(registerIn(page, "GOOD")).toBeVisible();
});

test("an empty text has no map, and undo brings the map back, also with an error", async ({
  page,
}) => {
  await open(page, `addrmap top { ${REGISTER} A; };`);
  await page.keyboard.press("Control+e");
  await page.keyboard.press("Control+End");
  await page.keyboard.type("/");
  await expect(page.locator("[role=status]").filter({ hasText: "/" })).toBeVisible();
  await page.keyboard.press("Control+a");
  await page.keyboard.press("Delete");
  await expect(page.locator("[data-node]")).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(registerIn(page, "A")).toBeVisible();
});

test("the last of two files that arrive together opens", async ({ page }) => {
  await start(page);
  await page.evaluate(
    ([large, small]) => {
      for (const [name, text] of [
        ["large.rdl", large],
        ["small.rdl", small],
      ]) {
        const files = new DataTransfer();
        files.items.add(new File([text ?? ""], name ?? ""));
        const drop = { bubbles: true, cancelable: true, dataTransfer: files };
        document.body.dispatchEvent(new DragEvent("drop", drop));
      }
    },
    [chip(20_000), `addrmap top { ${REGISTER} LAST; };`] as const,
  );
  await expect(registerIn(page, "LAST")).toBeVisible();
  await page.waitForTimeout(500);
  await expect(page.getByRole("button", { name: /small/u })).toBeVisible();
});

test("a cut across the start of the open register keeps it open, and undo repairs it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, `addrmap top {\n${REGISTER} A;\nreg {\nfield { sw = rw; } value[8];\n} B;\n};`);
  await registerIn(page, "B").click();
  await page.keyboard.press("Control+e");
  await editor(page).getByText("field { sw = rw; } value[8];", { exact: true }).click();
  await page.keyboard.press("Home");
  for (let step = 0; step < 8; step += 1) await page.keyboard.press("ArrowRight");
  for (const key of ["ArrowUp", "Home", "ArrowLeft"]) await page.keyboard.press(`Shift+${key}`);
  await page.keyboard.press("Delete");
  const fields = page.getByRole("table", { name: "Fields" });
  await expect(fields).toBeVisible();
  const name = page.getByRole("textbox", { name: "Register name" });
  await expect(name).toBeDisabled();
  await expect(name).toHaveValue("B");
  await page.keyboard.press("Control+z");
  await expect(name).toBeEnabled();
  await expect(name).toHaveValue("B");
  await expect(fields).toBeVisible();
});

test("an array with two dimensions names each element, and the arrows reach its closed runs", async ({
  page,
}) => {
  await open(page, `addrmap top { ${REGISTER} FIRST; regfile { ${REGISTER} A; } grid[2][3]; };`);
  await registerIn(page, "FIRST").focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("button", { name: "grid [0][0]" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(registerIn(page, "A")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  const others = page.getByRole("button", { name: "grid [0][1]…[1][2]" });
  await expect(others).toBeFocused();
  await others.press("Enter");
  await expect(page.getByRole("button", { name: "grid [0][1]", exact: false })).toBeFocused();
});

test("the element that a click opens has the focus and its bytes in the strip", async ({
  page,
}) => {
  await open(page, `addrmap top { regfile { ${REGISTER} A; } CH[6] += 0x10; };`);
  for (const [run, name] of [
    ["CH [1…5]", "CH [1]"],
    ["CH [2…5]", "CH [2]"],
    ["CH [0…1]", "CH [1]"],
  ] as const) {
    await page.getByRole("button", { name: run }).click();
    await expect(page.getByRole("button", { name, exact: false }).first()).toBeFocused();
    await expect(page.locator(".foot").getByText(name)).toBeVisible();
  }
});

test("a register that gets the focus from a program after a click is selected", async ({
  page,
}) => {
  await open(page, chip(20));
  const ctrl = registerIn(page, "DMA0_CTRL");
  await ctrl.click();
  await ctrl.click();
  await expect(page.getByRole("textbox", { name: "dma0_ctrl_value name" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(ctrl).toBeFocused();
  await expect(ctrl).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await expect(ctrl).toHaveAttribute("aria-expanded", "false");
  await registerIn(page, "DMA0_TIMER").evaluate((register) => register.focus());
  await page.keyboard.press("ArrowDown");
  await expect(registerIn(page, "DMA0_COUNT")).toBeFocused();
});

for (const width of [320, 820]) {
  test(`at ${width}px, Declaration shows its first lines and keeps its button in view`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 568 });
    await open(page, chip(4).replace("reg {", "reg {\n" + "// line\n".repeat(40)));
    await registerIn(page, "DMA0_CTRL").press("Enter");
    const toggle = page.getByRole("button", { name: "Declaration" });
    const source = page.getByLabel("Declaration");
    await toggle.click();
    await expect(toggle).toBeInViewport({ ratio: 1 });
    const top = await source.evaluate((el) => el.getBoundingClientRect().top);
    const footer = await mapStrip(page).evaluate((el) => el.getBoundingClientRect().top);
    expect(top).toBeGreaterThan(await toggle.evaluate((el) => el.getBoundingClientRect().bottom));
    expect(footer - top).toBeGreaterThan(60);
    await toggle.click();
    await expect(source).toHaveCount(0);
    await expect(toggle).toBeInViewport({ ratio: 1 });
  });
}

test("PageDown reaches the end of a long declaration of a short register", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const lines = Array.from({ length: 40 }, (_, index) => `// line ${index}`).join("\n");
  await open(page, `addrmap top {\nreg {\n${lines}\nfield { sw = rw; } value[8];\n} A;\n};`);
  await registerIn(page, "A").click();
  await page.getByRole("button", { name: "Declaration" }).click();
  const source = page.getByLabel("Declaration");
  await expect(source).toContainText(lines);
  await expect(source).toContainText("} A;");
  const bottom = () => source.evaluate((el) => el.getBoundingClientRect().bottom);
  const edge = await mapStrip(page).evaluate((el) => el.getBoundingClientRect().top);
  expect(await bottom()).toBeGreaterThan(edge);
  await page.keyboard.press("PageDown");
  await expect.poll(bottom).toBeLessThanOrEqual(edge);
  await expect(source).toBeInViewport();
});

const PPC = `reg { field { sw = rw; } MODE[0:3] = 0x9; field { sw = r; } COUNT[8:31]; }`;

/** The bit number above each end of a field, in the ruler that belongs to its strip. */
function numbersAt(page: Page, register: string, field: string) {
  return registerIn(page, register)
    .getByText(field, { exact: true })
    .evaluate((block) => {
      const ruler = block.closest(".strip")?.previousElementSibling;
      const { left, right } = block.getBoundingClientRect();
      const numbers = [...(ruler?.querySelectorAll(".ruler span") ?? [])].filter((number) => {
        const box = number.getBoundingClientRect();
        const middle = (box.left + box.right) / 2;
        return left < middle && middle < right && number.textContent !== "";
      });
      return [numbers.at(0)?.textContent, numbers.at(-1)?.textContent];
    });
}

test("the numbers above a field are the ones in its text, also with msb0", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, `addrmap top { msb0; ${PPC} PPC; };`);
  await expect(registerIn(page, "PPC")).toHaveAccessibleName(/MODE \[0:3\]/u);
  await registerIn(page, "PPC").click();
  expect(await numbersAt(page, "PPC", "MODE")).toEqual(["0", "3"]);
  expect(await numbersAt(page, "PPC", "COUNT")).toEqual(["8", "31"]);

  const plain = "reg { field { sw = rw; } LEVEL[3:0]; } PLAIN;";
  await dropFile(page, `addrmap top { ${plain} addrmap { msb0; ${PPC} PPC; } bridge; };`);
  await registerIn(page, "PLAIN").waitFor();
  const ruler = registerIn(page, "PPC").locator(".ruler span");
  await expect(ruler.first()).toHaveText("0");
  await expect(ruler.last()).toHaveText("31");
  await registerIn(page, "PLAIN").click();
  expect(await numbersAt(page, "PLAIN", "LEVEL")).toEqual(["3", "0"]);
  await page.getByRole("button", { name: "Next register" }).click();
  expect(await numbersAt(page, "PPC", "MODE")).toEqual(["0", "3"]);
  await expectFieldRow(page, "MODE", { bits: "0:3", sw: "rw", hw: "rw", reset: "0x9" });
});

test("a register that another compiler puts elsewhere has a sign and its other address", async ({
  page,
}) => {
  const files = `regfile { ${REGISTER} A; regfile { ${REGISTER} X; } inner[2] += 0x10; ${REGISTER} B; } outer;`;
  await open(page, `addrmap top { ${files} };`);
  await expect(registerIn(page, "A")).not.toContainText("≠");
  await expect(registerIn(page, "B")).toContainText("≠");
  await registerIn(page, "B").click();
  await expect(page.getByText("systemrdl-compiler 0x0000_0024")).toBeVisible();
  await expect(page.getByRole("button", { name: "Next error" })).toHaveCount(0);
});

test("each element of an array has its own other address", async ({ page }) => {
  // B ends an element at 0x1C here, and at 0x28 in the other compiler, so the distance grows by 0xC.
  const inner = `regfile { ${REGISTER} X; } inner[2] += 0x10;`;
  await open(
    page,
    `addrmap top { regfile { ${REGISTER} A; ${inner} ${REGISTER} B; } outer[3] @ 0x100; };`,
  );
  const other = (element: number) =>
    page.getByRole("button", { name: `outer [${element}]` }).locator(".other");
  await expect(page.getByRole("button", { name: "outer [0]" })).toBeVisible();
  await expect(other(0)).toHaveAttribute("title", "systemrdl-compiler += 0x28");
  await expect(other(1)).toHaveAttribute("title", "systemrdl-compiler 0x0000_0128");
  await expect(other(2)).toHaveAttribute("title", "systemrdl-compiler 0x0000_0150");
  await page.getByRole("button", { name: "outer [1]" }).click();
  await expect(page.locator(".foot")).toContainText("systemrdl-compiler 0x0000_0128");
  await expect(page.getByRole("button", { name: "outer [1]" })).toHaveAccessibleName(
    /systemrdl-compiler 0x0000_0128/u,
  );
});

test("the selected register stays in view when the window gets narrow", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, chip(400));
  await registerIn(page, "DMA0_LIMIT").click();
  await page.keyboard.press("Control+e");
  await expect(registerIn(page, "DMA0_LIMIT")).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 1100, height: 900 });
  await expect(registerIn(page, "DMA0_LIMIT")).toBeVisible();
  await expect
    .poll(async () => {
      const row = await registerIn(page, "DMA0_LIMIT").boundingBox();
      const source = await page.getByRole("region", { name: "Source" }).boundingBox();
      return row !== null && source !== null && row.y + row.height <= source.y && row.y > 60;
    })
    .toBe(true);
});

test("the selected register stays in view when the window gets low", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, chip(400));
  await registerIn(page, "DMA0_CTRL").focus();
  for (let row = 0; row < 14; row += 1) await page.keyboard.press("ArrowDown");
  const register = registerIn(page, "DMA1_COUNT");
  await expect(register).toBeFocused();
  await expect(register).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 1440, height: 500 });
  await expect
    .poll(async () => {
      const row = await register.boundingBox();
      const strip = await page.locator(".foot").boundingBox();
      return row !== null && strip !== null && row.y > 0 && row.y + row.height <= strip.y;
    })
    .toBe(true);
});

for (const width of [390, 1440]) {
  test(`long register names keep their suffix and full strip text across steps at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const prefix = `INTERRUPT_${"CONTROLLER_".repeat(width === 390 ? 2 : 6)}`;
    const first = `${prefix}ENABLE`;
    const second = `${prefix}STATUS`;
    await open(
      page,
      `addrmap top { ${REGISTER} ${first}; ${REGISTER} ${second}; ${REGISTER} SHORT; };`,
    );
    const footer = mapStrip(page);
    const heading = page.getByRole("heading", { level: 1 });
    const shown = () =>
      heading.locator("[data-short]").evaluate((el) => getComputedStyle(el, "::after").content);
    await registerIn(page, first).click();
    await expect.poll(shown).toMatch(/^"INT.*….*ENABLE"$/u);
    await expect(footer.getByText(first)).toBeInViewport({ ratio: 1 });

    const next = page.getByRole("button", { name: "Next register" });
    if (width === 390) await next.click();
    else await page.keyboard.press("Alt+Shift+ArrowDown");
    await expect.poll(shown).toMatch(/^"INT.*….*STATUS"$/u);
    await expect(footer.getByText(second)).toBeInViewport({ ratio: 1 });

    if (width === 390) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await expect(footer.getByText(second)).toHaveCount(0);
      await page.setViewportSize({ width, height: 900 });
      await expect.poll(shown).toMatch(/^"INT.*….*STATUS"$/u);
      await expect(footer.getByText(second)).toBeInViewport({ ratio: 1 });
    }
    await next.click();
    await expect(registerIn(page, "SHORT")).toHaveAttribute("aria-expanded", "true");
    await expect(footer.getByText("SHORT")).toHaveCount(0);
  });
}

test("More details reaches the end of a wrapped name and updates when it reflows", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const name = `INTERRUPT_${"CONTROLLER_".repeat(8)}ENABLE`;
  await open(page, `addrmap top { ${REGISTER} ${name}; };`);
  await registerIn(page, name).click();
  const footer = mapStrip(page);
  const whole = footer.getByText(name);
  const more = footer.getByRole("button");
  await expect(more).toHaveText("↓");
  const target = await more.evaluate((el) => el.getBoundingClientRect());
  expect(target.width).toBeGreaterThanOrEqual(44);
  expect(target.height).toBeGreaterThanOrEqual(44);
  await expect(more).toHaveAccessibleName("More details");
  const initialTop = await whole.evaluate((el) => el.getBoundingClientRect().top);
  expect(initialTop).toBeGreaterThan(target.bottom);
  const bottom = await footer.evaluate((el) => el.getBoundingClientRect().bottom);
  expect(await whole.evaluate((el) => el.getBoundingClientRect().bottom)).toBeGreaterThan(bottom);
  await more.click();
  await expect(more).toHaveText("↑");
  expect(await whole.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
    bottom,
  );
  await more.click();
  await expect(more).toHaveText("↓");
  expect(await whole.evaluate((el) => el.getBoundingClientRect().top)).toBe(initialTop);
  await page.setViewportSize({ width: 690, height: 568 });
  await expect(whole).toBeInViewport({ ratio: 1 });
  await expect(more).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 568 });
  await expect(more).toHaveText("↓");
});

test("a two-line register name needs a second page only with a field legend", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const name = "VERY_LONG_PERIPHERAL_CONFIGURATION_CONTROL_REGISTER_0_WITH_EVEN_MORE_WORDS";
  await open(
    page,
    `enum mode_e { idle = 0; active = 1; paused = 2; };
addrmap top { reg {
  field { sw = rw; } ENABLE[0:0];
  field { sw = rw; encode = mode_e; } MODE[3:1];
} ${name}; };`,
  );
  await registerIn(page, name).click();
  const footer = mapStrip(page);
  const more = footer.getByRole("button", { name: "More details" });
  await expect(footer.getByText(name)).toBeInViewport({ ratio: 1 });
  await expect(more).toHaveCount(0);
  await fieldInput(page, "MODE name").click();
  const last = footer.getByText(/paused/u);
  await expect(last).not.toBeInViewport();
  await more.click();
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(more).toHaveText("↑");
  await fieldInput(page, "ENABLE name").click();
  await expect(more).toHaveCount(0);
  await expect(footer.getByText(name)).toBeInViewport({ ratio: 1 });
});

async function loadSharedArray(page: Page) {
  const modes = Array.from({ length: 16 }, (_, i) => `configuration_mode_${i} = ${i};`);
  await open(
    page,
    `enum mode_e { ${modes.join(" ")} };
reg shared_wide_channel_ctrl_t {
  regwidth = 64;
  field { sw = rw; encode = mode_e; } MODE[3:0] = mode_e::configuration_mode_2;
  field {} payload[63:4] = 0;
};
addrmap chip {
  shared_wide_channel_ctrl_t A[16] @ 0x0 += 0x10;
  shared_wide_channel_ctrl_t B[16] @ 0x200 += 0x10;
};`,
  );
}

test("the reset word, mask, array and shared type stay clear of each other and the pager", async ({
  page,
}) => {
  await page.setViewportSize({ width: 925, height: 568 });
  await loadSharedArray(page);
  await page.getByText("A [16]", { exact: true }).click();
  await fieldInput(page, "MODE name").click();
  const footer = mapStrip(page);
  const more = footer.getByRole("button", { name: "More details" });
  await expect(more).toBeInViewport({ ratio: 1 });
  const groups = footer
    .getByText(/^(?:Reset word|Mask|\[16\])/u)
    .or(footer.getByText("shared_wide_channel_ctrl_t × 2"));
  await expect(groups).toHaveCount(4);
  const pager = await more.evaluate((el) => el.getBoundingClientRect());
  const boxes = await groups.evaluateAll((els) => els.map((el) => el.getBoundingClientRect()));
  for (const [i, box] of boxes.entries()) {
    const previous = boxes[i - 1];
    if (previous && box.top < previous.bottom)
      expect(box.left - previous.right).toBeGreaterThanOrEqual(12);
    expect(box.right).toBeLessThan(pager.left);
  }
  const legend = footer.getByText(/configuration_mode_0$/u);
  await expect(legend).toBeInViewport({ ratio: 1 });
  expect(await legend.evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(
    Math.max(...boxes.map((box) => box.bottom)),
  );
});

for (const width of [320, 925]) {
  test(`the focused field stays above a growing strip until PageUp at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 568 });
    await loadSharedArray(page);
    await page.getByText("A [16]", { exact: true }).click();
    const mode = fieldInput(page, "MODE name");
    if (width === 320) await mode.click();
    else await fieldInput(page, "payload name").press("ArrowDown");

    await expect(mapStrip(page).getByRole("button", { name: "More details" })).toBeInViewport();
    await expect(mode).toBeFocused();
    await expect(mode).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("PageUp");
    await expect(mode).not.toBeInViewport();
    await page.setViewportSize({ width, height: 520 });
    await expect(page.getByRole("button", { name: "Back to registers" })).toBeInViewport({
      ratio: 1,
    });
    await expect(mode).toBeFocused();
  });
}

for (const route of ["a bit block", "Find"]) {
  test(`opening a field from ${route} keeps it visible after the legend appears`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await loadSharedArray(page);
    if (route === "Find") {
      await page.keyboard.press("/");
      await fieldInput(page, "Find").fill("MODE");
      await page.keyboard.press("Enter");
    } else {
      await page
        .getByRole("button", { name: /^A \[16\]/u })
        .locator('[data-field="1"]')
        .click();
    }
    const mode = fieldInput(page, "MODE name");
    await expect(mode).toBeFocused();
    await expect(mapStrip(page).getByRole("button", { name: "More details" })).toBeInViewport({
      ratio: 1,
    });
    await expect(mode).toBeInViewport({ ratio: 1 });
  });
}

test("clicking the visible part of a field reveals it above its legend", async ({ page }) => {
  await page.setViewportSize({ width: 925, height: 568 });
  await loadSharedArray(page);
  await page.getByText("A [16]", { exact: true }).click();
  const mode = fieldInput(page, "MODE name");
  await expect(mode).toBeInViewport();
  await expect(mode).not.toBeInViewport({ ratio: 1 });
  const { left, top } = await mode.evaluate((el) => el.getBoundingClientRect());
  await page.mouse.click(left + 12, top + 6);
  await expect(mode).toBeFocused();
  await expect(mapStrip(page).getByRole("button", { name: "More details" })).toBeInViewport({
    ratio: 1,
  });
  await expect(mode).toBeInViewport({ ratio: 1 });
});
