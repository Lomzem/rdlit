import { expect, type Locator, type Page } from "@playwright/test";
import { box, exportedSource, open, registerIn, strip, test, textOf } from "./chip.ts";

const FIELD = "field { sw = rw; hw = r; }";

/** Two uses of one type, and an enum that two fields have. */
const TEXT = `enum rate_e {
  slow = 0;
  fast = 1;
};
reg port_t { ${FIELD} mode[2] = 0x1; field { encode = rate_e; } rate[4]; };
addrmap top {
  regfile { port_t CFG; port_t STAT; } PORT @ 0x0;
  reg { ${FIELD} run; ${FIELD} stop; } CTRL;
};
`;

async function linesOf(page: Page) {
  return (await textOf(page)).replaceAll("\r", "");
}

/** The library decides about the spaces around a property. */
function inOneLine(text: string) {
  return text.replaceAll(/\s+/gu, " ");
}

async function openProperties(page: Page, register: string, field: string) {
  await registerIn(page, register).click();
  await box(page, `${field} name`).click();
  await page.getByRole("button", { name: "Properties", exact: true }).click();
}

function encode(page: Page) {
  return page.getByRole("button", { name: /^Enum encoding\b/u });
}

async function choose(page: Page, name: string) {
  await encode(page).click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

for (const width of [390, 1440]) {
  test.describe(`at ${width} px`, () => {
    test.use({ viewport: { width, height: 900 } });

    test("a new enum gets its names and values, and one step takes all of it back", async ({
      page,
    }) => {
      await open(page, TEXT.replaceAll("\n", "\r\n"));
      await openProperties(page, "CFG", "mode");
      await choose(page, "New enum");
      await expect(box(page, "Enum name")).toBeFocused();
      await expect(box(page, "Enum name")).toHaveValue("mode_e");
      await expect(strip(page)).toContainText("port_t × 2");

      await page.keyboard.press("Enter");
      await expect(box(page, "Value 0 name")).toBeFocused();
      await expect(page.getByRole("alert")).toContainText(["Name required"]);
      await box(page, "Value 0 name").fill("off");
      await box(page, "Value 1").fill("4");
      await expect(page.getByRole("alert")).toContainText(["Max 0x3"]);
      await box(page, "Value 1").fill("0");
      await expect(page.getByRole("alert")).toContainText(["Value in use"]);
      await box(page, "Value 1").fill("2");
      await box(page, "Value 1 name").fill("off");
      await expect(page.getByRole("alert")).toContainText(["Name in use"]);
      await box(page, "Value 1 name").fill("on");
      await page.getByRole("button", { name: "+ Value" }).click();
      await page.keyboard.type("test");
      await page.keyboard.press("Enter");

      await expect(encode(page)).toHaveAccessibleName("Enum encoding mode_e");
      await expect(encode(page)).toHaveText(/mode_e/u);
      await expect(encode(page)).toBeFocused();
      const definition = "enum mode_e {\n  off = 0x0;\n  on = 0x2;\n  test = 0x3;\n};\nreg port_t";
      const after = TEXT.replace("reg port_t", definition).replace(
        "hw = r; } mode",
        "hw = r;\n  encode = mode_e;\n} mode",
      );
      await expect.poll(() => linesOf(page)).toBe(after);
      await page.keyboard.press("Control+z");
      await expect.poll(() => linesOf(page)).toBe(TEXT);
    });

    test("the enum of a field is chosen, changed for all fields, and taken away", async ({
      page,
    }) => {
      await open(page, TEXT);
      await openProperties(page, "CTRL", "stop");
      await choose(page, "rate_e");
      const chosen = TEXT.replace("} stop", "\n  encode = rate_e;\n} stop");
      await expect(encode(page)).toHaveText(/rate_e/u);
      expect(inOneLine(await linesOf(page))).toBe(inOneLine(chosen));

      await choose(page, "Edit rate_e");
      await expect(strip(page)).toContainText("rate_e × 3");
      await box(page, "Enum name").fill("speed_e");
      await box(page, "Value 1 name").fill("quick");
      await page.keyboard.press("Enter");
      await expect(encode(page)).toHaveText(/speed_e/u);
      const changed = await linesOf(page);
      expect(changed).not.toContain("rate_e");
      expect(changed).toContain("quick = 1;");

      await choose(page, "None");
      await expect(encode(page)).toHaveText(/—/u);
      const without = TEXT.replaceAll("rate_e", "speed_e").replace("fast", "quick");
      expect(inOneLine(await linesOf(page))).toBe(inOneLine(without));
    });
  });
}

test("Undo in the form is that of its box, and the text stays", async ({ page }) => {
  await open(page, TEXT);
  await openProperties(page, "CFG", "mode");
  await choose(page, "New enum");
  await box(page, "Value 0 name").click();
  await page.keyboard.type("off");
  await page.keyboard.press("Control+z");
  await expect(box(page, "Value 0 name")).toHaveValue("");
  expect(await linesOf(page)).toBe(TEXT);
});

test("a save stops at a form that is not complete", async ({ page }) => {
  await open(page, TEXT);
  await openProperties(page, "CFG", "mode");
  await choose(page, "New enum");
  await box(page, "Value 0 name").fill("off");
  await page.keyboard.press("Control+s");
  await expect(box(page, "Value 1 name")).toBeFocused();
  await expect(page.getByRole("alert")).toContainText(["Name required"]);
  await box(page, "Value 1 name").fill("on");
  await expect(page.getByRole("alert")).toHaveText([""]);
});

test("Next register keeps an incomplete enum open and commits it when complete", async ({
  page,
}) => {
  await open(page, TEXT);
  await openProperties(page, "CFG", "mode");
  await choose(page, "New enum");
  await box(page, "Value 0 name").fill("off");
  const next = page.getByRole("button", { name: "Next register", exact: true });
  await next.click();
  await expect(box(page, "Register name")).toHaveValue("CFG");
  await expect(box(page, "Value 1 name")).toBeFocused();
  await expect(
    page.getByRole("group", { name: "Enum", exact: true }).getByRole("alert"),
  ).toHaveText("Name required");
  expect(await linesOf(page)).toBe(TEXT);

  await expect(box(page, "Value 0 name")).toHaveValue("off");
  await box(page, "Value 1 name").fill("on");
  await next.click();
  await expect(box(page, "Register name")).toHaveValue("STAT");
  await expect.poll(() => linesOf(page)).toContain("encode = mode_e;");
});

test("Escape leaves the form and then the properties", async ({ page }) => {
  await open(page, TEXT);
  await openProperties(page, "CFG", "mode");
  await choose(page, "New enum");
  await page.keyboard.press("Escape");
  await expect(encode(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(encode(page)).toHaveCount(0);
});

const LONG = "peripheral_operating_mode_configuration_selection_e";
const LONG_TEXT = `enum ${LONG} { off = 0; on = 1; };
addrmap top {
  reg { field { sw = rw; hw = r; onread = rclr; onwrite = woset; encode = ${LONG}; } F[4] = 0x1; } A;
};
`;

/** Where each part of the panel stands, and whether something in it has no room. */
function partsOf(page: Page) {
  return page.locator("[data-panel]").evaluate((panel) => {
    const right = panel.getBoundingClientRect().right;
    const parts = [...panel.querySelectorAll<HTMLElement>("button, .line > span:first-child")];
    return parts.map((part) => {
      const { x, y, width } = part.getBoundingClientRect();
      const [at, isCut] = [[Math.round(x), Math.round(y)], x + width > right + 0.5];
      return { name: part.textContent.trim().split(/\s/u)[0] ?? "", at, isCut };
    });
  });
}

/** The left edge and the middle of the letters. */
function lettersOf(locator: Locator) {
  return locator.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const isBox = element instanceof HTMLInputElement;
    const { x, y, height } = (isBox ? element : range).getBoundingClientRect();
    const padding = isBox ? Number.parseFloat(getComputedStyle(element).paddingLeft) : 0;
    return { x: Math.round(x + padding), y: Math.round(y + height / 2) };
  });
}

for (const width of [390, 1100, 1440]) {
  test.describe(`the row of the enum at ${width} px`, () => {
    test.use({ viewport: { width, height: 900 } });

    test("a long name cuts nothing, and Edit moves nothing", async ({ page }) => {
      await open(page, LONG_TEXT);
      await openProperties(page, "A", "F");
      const before = await partsOf(page);
      expect(before.filter(({ isCut }) => isCut)).toEqual([]);
      const labels = before.map(({ name }) => name);
      expect(labels).toEqual(
        expect.arrayContaining(["Description", "Enum", "Hardware", "Counter", "Interrupt"]),
      );
      await expect(encode(page)).toHaveAttribute("title", LONG);
      const name = await lettersOf(encode(page).locator("span").first());
      const close = await page.getByRole("button", { name: "Close", exact: true }).boundingBox();

      await choose(page, `Edit ${LONG}`);
      expect(await lettersOf(box(page, "Enum name"))).toEqual(name);
      const during = await partsOf(page);
      expect(during.filter((one) => one.isCut)).toEqual([]);
      const placeOf = (parts: typeof before, label: string) =>
        parts.find((one) => one.name === label)?.at;
      for (const label of ["Description", "Enum"])
        expect(placeOf(during, label)).toEqual(placeOf(before, label));
      await page.keyboard.press("Escape");
      expect(await page.getByRole("button", { name: "Close", exact: true }).boundingBox()).toEqual(
        close,
      );
    });
  });
}

const RESETS = `enum mode_e { off = 0; on = 1; };
addrmap top {
  reg { ${FIELD} F[2] = mode_e::on; field { encode = mode_e; } M[2]; } A;
  reg { ${FIELD} G[2] = mode_e::on; } B;
  reg { field { sw = rw; counter; incrvalue = mode_e::off; } H[2] = 0; } C;
};
`;

for (const width of [390, 1440]) {
  test.describe(`what an enum changes at ${width} px`, () => {
    test.use({ viewport: { width, height: 900 } });

    test("the form names the fields whose reset changes, and refuses the rest", async ({
      page,
    }) => {
      await open(page, RESETS);
      await openProperties(page, "A", "M");
      await choose(page, "Edit mode_e");
      const names = page.locator("[data-panel]").getByRole("status");
      await expect(names).toHaveText("");
      await box(page, "Value 1").fill("3");
      await expect(names).toHaveText("+ F, B.G");
      await box(page, "Value 1").fill("1");
      await expect(names).toHaveText("");
      await box(page, "Value 1").fill("2");
      await page.keyboard.press("Enter");
      await expect(encode(page)).toBeFocused();
      await expect.poll(() => linesOf(page)).toBe(RESETS.replace("on = 1", "on = 2"));

      await choose(page, "Edit mode_e");
      await box(page, "Value 0").fill("3");
      await page.keyboard.press("Enter");
      await expect(page.getByRole("alert")).toContainText(["Also changes H->incrvalue"]);
      await expect(box(page, "Value 0")).toHaveValue("3");
      expect(await linesOf(page)).toBe(RESETS.replace("on = 1", "on = 2"));
    });

    test("a wide number leaves room for its name and for the reason", async ({ page }) => {
      await open(page, LONG_TEXT);
      await openProperties(page, "A", "F");
      await choose(page, `Edit ${LONG}`);
      await box(page, "Value 1").fill("0x123456789ABCDEF0");
      const alert = page.locator("[data-panel]").getByRole("alert");
      await expect(alert).toHaveText("Max 0xF");
      expect(await alert.evaluate((one) => one.scrollWidth <= one.clientWidth)).toBe(true);
      expect((await partsOf(page)).filter(({ isCut }) => isCut)).toEqual([]);
      const name = await box(page, "Value 1 name").boundingBox();
      expect(name?.width).toBeGreaterThan(100);
    });
  });
}

test("Escape in a menu gives the focus back to its button", async ({ page }) => {
  await open(page, LONG_TEXT);
  await openProperties(page, "A", "F");
  const member = page.locator("[data-field-row='0'] [aria-haspopup=menu]").first();
  const menus = [encode(page), member, page.getByRole("button", { name: "More", exact: true })];
  for (const button of menus) {
    await button.click();
    await expect(page.getByRole("menu")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menuitem")).toHaveCount(0);
    await expect(button).toBeFocused();
  }
});

test("a long name in the menu ends with dots, and the pointer shows all of it", async ({
  page,
}) => {
  await open(page, LONG_TEXT);
  await openProperties(page, "A", "F");
  await encode(page).click();
  const label = page
    .getByRole("menuitem", { name: `Edit ${LONG}` })
    .locator("span")
    .first();
  await expect(label).toHaveCSS("text-overflow", "ellipsis");
  await expect(label).toHaveAttribute("title", `Edit ${LONG}`);
  const isShort = await label.evaluate((one) => one.scrollWidth > one.clientWidth);
  expect(isShort).toBe(true);
});

test("P moves the focus into the properties, and Escape gives it back", async ({ page }) => {
  await open(page, TEXT);
  await registerIn(page, "CTRL").click();
  await page.getByRole("button", { name: "Properties", exact: true }).focus();
  for (const key of ["Enter", "p"]) {
    await page.keyboard.press(key);
    await expect(box(page, "Description")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-panel]")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Properties", exact: true })).toBeFocused();
  }
});

for (const width of [960, 1440]) {
  test.describe(`return from the source at ${width} px`, () => {
    test.use({ viewport: { width, height: 900 } });
    test("the source goes on and off, and the focus is in the same box of the form", async ({
      page,
    }) => {
      await open(page, TEXT);
      await openProperties(page, "CFG", "mode");
      await choose(page, "New enum");
      await box(page, "Value 1 name").fill("on");
      await page.keyboard.press("Control+e");
      await expect(page.getByRole("textbox", { name: "SystemRDL" })).toBeFocused();
      await page.keyboard.press("Control+e");
      await expect(box(page, "Value 1 name")).toBeFocused();
      await expect(box(page, "Value 1 name")).toHaveValue("on");
    });

    test("the source goes on and off, and the focus is in the same control of the properties", async ({
      page,
    }) => {
      await open(page, TEXT);
      await openProperties(page, "CFG", "mode");
      const panel = page.locator("[data-panel]");
      for (const control of [box(page, "Description"), panel.locator("[data-key=counter]")]) {
        await control.focus();
        await page.keyboard.press("Control+e");
        await expect(page.getByRole("textbox", { name: "SystemRDL" })).toBeFocused();
        if (width === 960) {
          await registerIn(page, "STAT").click();
          await page.getByRole("button", { name: "Close source", exact: true }).click();
        } else await page.keyboard.press("Control+e");
        await expect(control).toBeFocused();
      }
      // The focus goes back to the panel only if it was there.
      await box(page, "mode name").focus();
      await page.keyboard.press("Control+e");
      await page.keyboard.press("Control+e");
      await expect(box(page, "mode name")).toBeFocused();
    });
  });
}

test("widening the source refreshes the resets affected by an open enum", async ({ page }) => {
  await page.setViewportSize({ width: 960, height: 900 });
  await open(
    page,
    `enum rate_e { slow = 0; fast = 1; };
addrmap top {
  reg {
    field { sw = rw; encode = rate_e; } FIELD_1[2:1];
  } foo;
};`,
  );
  await openProperties(page, "foo", "FIELD_1");
  await choose(page, "Edit rate_e");
  await page.keyboard.press("Control+e");
  const line = page.locator(".cm-line", { hasText: "FIELD_1" });
  await line.click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("\n    field { sw = rw; reset = rate_e::fast; } FIELD_2[4:3];");
  await line.click();
  await expect(registerIn(page, "foo")).toHaveAccessibleName(/FIELD_2/u);

  await page.setViewportSize({ width: 1440, height: 900 });
  await box(page, "Value 1").fill("0x2");
  const form = page.getByRole("group", { name: "Enum" });
  await expect(form.getByRole("status")).toHaveText("+ FIELD_2");
  await form.getByRole("button", { name: "Set", exact: true }).click();
  await expect(page.locator(".cm-line", { hasText: "rate_e {" })).toContainText("fast = 2");
  await expect(form).toHaveCount(0);
});

function stallWorker(page: Page, ms = 1200) {
  const [worker] = page.workers();
  return worker?.evaluate((duration) => {
    const end = Date.now() + duration;
    while (Date.now() < end);
  }, ms);
}

test("only requested fields load enum choices, and a new source revision replaces them", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, TEXT);
  const worker = page.workers()[0];
  if (!worker) throw new Error("Missing compiler");
  await worker.evaluate(() => {
    addEventListener("message", ({ data }: MessageEvent<{ about?: string }>) => {
      if (data.about === "enums") performance.mark("enum question");
    });
  });
  const asked = () => worker.evaluate(() => performance.getEntriesByName("enum question").length);
  await openProperties(page, "CTRL", "stop");
  await encode(page).click();
  await expect(page.getByRole("menuitem")).toHaveText(["rate_e", "New enum"]);
  await page.keyboard.press("Escape");
  expect(await asked()).toBe(1);

  await box(page, "run name").click();
  // Wait past the compiler's quiet period. A passive lookup would have reached the Worker.
  await page.waitForTimeout(350);
  expect(await asked()).toBe(1);
  await encode(page).click();
  await expect(page.getByRole("menuitem")).toHaveText(["rate_e", "New enum"]);
  await page.keyboard.press("Escape");
  expect(await asked()).toBe(2);
  await box(page, "stop name").click();
  await encode(page).click();
  await expect(page.getByRole("menuitem")).toHaveText(["rate_e", "New enum"]);
  await page.keyboard.press("Escape");
  expect(await asked()).toBe(2);

  await page.keyboard.press("Control+e");
  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("enum extra_e { zero = 0; };\n");
  await page.waitForTimeout(350);
  expect(await asked()).toBe(2);
  await page.keyboard.press("Control+e");
  await expect(page.locator("[data-panel]")).toBeVisible();
  expect(await asked()).toBe(2);
  await encode(page).click();
  await expect(page.getByRole("menuitem")).toHaveText(["extra_e", "rate_e", "New enum"]);
  expect(await asked()).toBe(3);
});

test("encode waits for the new source even when the previous menu is cached", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, TEXT);
  await openProperties(page, "CTRL", "stop");
  await encode(page).click();
  await expect(page.getByRole("menuitem")).toHaveText(["rate_e", "New enum"]);
  await page.keyboard.press("Escape");
  const free = stallWorker(page);
  await page.keyboard.press("Control+e");
  await page.keyboard.press("Control+Home");
  await page.keyboard.insertText("enum extra_e { zero = 0; };\n");
  await page.keyboard.press("Control+e");
  await encode(page).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await free;
  await expect(page.getByRole("menuitem")).toHaveText(["extra_e", "rate_e", "New enum"]);
});

test("clicking encode while enums load waits for the answer and opens the complete menu", async ({
  page,
}) => {
  await open(page, TEXT.replaceAll("rate_e", "clock_e"));
  await registerIn(page, "CTRL").click();
  await box(page, "stop name").click();
  const free = stallWorker(page);
  await page.getByRole("button", { name: "Properties", exact: true }).click();
  await expect(encode(page)).toBeEnabled();
  await encode(page).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.keyboard.press("c");
  await expect(page.getByRole("button", { name: "Changes", exact: true })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await free;
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(page.getByRole("menuitem")).toHaveText(["clock_e", "New enum"]);
  const clock = page.getByRole("menuitem", { name: "clock_e", exact: true });
  await expect(clock).toBeFocused();
  await clock.click();
  await expect(encode(page)).toHaveText(/clock_e/u);
});

test("fast Tab and key on encode while enums load never hits onread and opens the menu", async ({
  page,
}) => {
  await open(page, TEXT);
  await registerIn(page, "CTRL").click();
  await box(page, "stop name").click();
  const free = stallWorker(page);
  await page.getByRole("button", { name: "Properties", exact: true }).click();
  await expect(box(page, "Description")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(encode(page)).toBeFocused();
  await page.keyboard.press("Space");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "On read" })).toHaveValue("");
  await free;
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(page.getByRole("menuitem")).toHaveText(["rate_e", "New enum"]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(encode(page)).toBeFocused();
  expect(await linesOf(page)).toBe(TEXT);
});

test("leaving encode before enums arrive cancels the pending menu open", async ({ page }) => {
  await open(page, TEXT);
  await registerIn(page, "CTRL").click();
  await box(page, "stop name").click();
  const free = stallWorker(page);
  await page.getByRole("button", { name: "Properties", exact: true }).click();
  await encode(page).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.keyboard.press("Tab");
  await expect(page.getByRole("combobox", { name: "On read" })).toBeFocused();
  await free;
  await page.waitForTimeout(200);
  await expect(page.getByRole("menu")).toHaveCount(0);
});

test("Escape during a pending encode open cancels the menu and keeps properties open", async ({
  page,
}) => {
  await open(page, TEXT);
  await registerIn(page, "CTRL").click();
  await box(page, "stop name").click();
  const free = stallWorker(page);
  await page.getByRole("button", { name: "Properties", exact: true }).click();
  await encode(page).click();
  await expect(page.getByRole("menu")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-panel]")).toBeVisible();
  await expect(encode(page)).toBeFocused();
  await free;
  await page.waitForTimeout(200);
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(page.locator("[data-panel]")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-panel]")).toHaveCount(0);
});

function resetMenu(page: Page, name: string) {
  return page.getByRole("button", { name: new RegExp(`^${name} reset enum`, "u") });
}

async function openUnassignedReset(page: Page, name: string) {
  await box(page, `${name} reset`).hover();
  const picker = resetMenu(page, name);
  await picker.click();
  return picker;
}

const BINDINGS = `enum mode_e { off = 0; on = 1; };
enum flag_e { idle = 0; busy = 1; };
addrmap top {
  reg {
    field { encode = mode_e; } mode[2] = 0;
    field { encode = flag_e; } flag[2] = mode_e::on;
    field {} state[2];
  } CTRL;
};
`;

for (const width of [390, 1440]) {
  test.describe(`enum reset at ${width} px`, () => {
    test.use({ viewport: { width, height: 850 } });
    test("a literal and an equal member stay distinct through focus, undo and redo", async ({
      page,
    }) => {
      await open(page, BINDINGS);
      await registerIn(page, "CTRL").click();
      const picker = resetMenu(page, "mode");
      await expect(picker).toHaveText(/mode_e/u);
      await expect(picker).not.toContainText("off");
      await expect(resetMenu(page, "flag")).toContainText("mode_e::on");
      await picker.click();
      await page.getByRole("menuitem", { name: /mode_e::off/u }).click();
      const reset = box(page, "mode reset");
      await expect(reset).toBeFocused();
      await expect(reset).toHaveValue("0x0");
      await expect(picker).toContainText("mode_e::off");
      await box(page, "flag name").focus();
      const bound = BINDINGS.replace("mode[2] = 0", "mode[2] = bit'(mode_e::off)");
      await expect.poll(() => linesOf(page)).toBe(bound);
      await page.keyboard.press("Control+z");
      await expect.poll(() => linesOf(page)).toBe(BINDINGS);
      await page.keyboard.press("Control+Shift+z");
      await expect.poll(() => linesOf(page)).toBe(bound);
      await picker.click();
      await page.getByRole("menuitem", { name: /Use number/u }).click();
      await expect.poll(() => linesOf(page)).toBe(BINDINGS.replace("mode[2] = 0", "mode[2] = 0x0"));
      await picker.click();
      await page.getByRole("menuitem", { name: "Clear reset" }).click();
      await expect(reset).toHaveValue("");
      await expect.poll(() => linesOf(page)).toBe(BINDINGS.replace("mode[2] = 0", "mode[2]"));
    });

    test("the keyboard can bind an unencoded field and assign its enum separately", async ({
      page,
    }) => {
      await open(page, BINDINGS);
      await registerIn(page, "CTRL").click();
      const reset = box(page, "state reset");
      await reset.focus();
      await page.keyboard.press("ArrowRight");
      const picker = resetMenu(page, "state");
      await expect(picker).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("menu")).toBeVisible();
      await page.keyboard.press("b");
      await page.keyboard.press("Enter");
      await expect(reset).toBeFocused();
      await expect(reset).toHaveValue("0x1");
      await expect(picker).toContainText("flag_e::busy");
      await expect
        .poll(() => linesOf(page))
        .toBe(BINDINGS.replace("field {} state", "field { reset = bit'(flag_e::busy); } state"));
      await picker.click();
      await page.getByRole("menuitem", { name: "Assign flag_e" }).click();
      await expect.poll(() => linesOf(page)).toMatch(/encode = flag_e;\s*\} state/u);
      await picker.click();
      await page.getByRole("menuitem", { name: "Edit flag_e" }).click();
      await expect(box(page, "Enum name")).toBeFocused();
      await box(page, "Value 1 name").fill("running");
      await page.keyboard.press("Enter");
      await expect(picker).toContainText("flag_e::running");
    });
  });
}

test("a new enum from the reset menu can supply the first reset", async ({ page }) => {
  await open(page, "addrmap top { reg { field {} mode[2]; } CTRL; };\n");
  await registerIn(page, "CTRL").click();
  const picker = await openUnassignedReset(page, "mode");
  await page.getByRole("menuitem", { name: "New enum" }).click();
  await expect(box(page, "Enum name")).toBeFocused();
  await box(page, "Value 0 name").fill("idle");
  await box(page, "Value 1 name").fill("run");
  await page.keyboard.press("Enter");
  await expect(picker).toContainText("mode_e");
  await expect(box(page, "mode reset")).toHaveValue("");
  await picker.click();
  await page.getByRole("menuitem", { name: /mode_e::run/u }).click();
  await expect.poll(() => linesOf(page)).toContain("reset = bit'(mode_e::run)");
  await box(page, "mode reset").fill("1");
  await page.keyboard.press("Enter");
  await expect.poll(() => linesOf(page)).toContain("reset = 0x1;");
  await expect(picker).not.toContainText("::");
});

test("a refused enum reset keeps the field's number and the source", async ({ page }) => {
  const text = `enum pulse_e { off = 0; on = 1; };
addrmap top { reg { field { sw = rw; hw = r; singlepulse; encode = pulse_e; } P = 0; } CTRL; };
`;
  await open(page, text);
  await registerIn(page, "CTRL").click();
  await resetMenu(page, "P").click();
  await page.getByRole("menuitem", { name: /pulse_e::on/u }).click();
  await expect(page.getByRole("group", { name: "Command" })).toContainText(
    "singlepulse needs 1 bit, reset 0",
  );
  await expect(box(page, "P reset")).toHaveValue("0x0");
  await expect(resetMenu(page, "P")).not.toContainText("::");
  expect(await linesOf(page)).toBe(text);
});

test("editing from the row waits for the enum's other reset uses", async ({ page }) => {
  await open(page, BINDINGS);
  await registerIn(page, "CTRL").click();
  await resetMenu(page, "mode").click();
  const edit = page.getByRole("menuitem", { name: "Edit mode_e" });
  await expect(edit).toBeVisible();
  const free = stallWorker(page, 2000);
  await edit.click();
  const form = page.getByRole("group", { name: "Enum" });
  await box(page, "Value 1").fill("2");
  await expect(form.getByRole("button", { name: "Set", exact: true })).toBeDisabled();
  await page.keyboard.press("Enter");
  await expect(form).toBeVisible();
  await free;
  await expect(form.getByRole("status")).toHaveText("+ flag");
  await page.keyboard.press("Enter");
  await expect(box(page, "flag reset")).toHaveValue("0x2");
});

test("a long list leaves reset and enum actions within reach", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 850 });
  const values = Array.from({ length: 36 }, (_, i) => `v${i} = ${i};`).join(" ");
  await open(
    page,
    `enum many_e { ${values} };
addrmap top { reg { field { encode = many_e; } m[6] = many_e::v35; } CTRL; };`,
  );
  await registerIn(page, "CTRL").click();
  await resetMenu(page, "m").click();
  for (const name of [/Use number/u, /Clear reset/u, /Edit many_e/u, /New enum/u]) {
    await expect(page.getByRole("menuitem", { name })).toBeInViewport({ ratio: 1 });
  }
  await page.keyboard.type("v25");
  await page.keyboard.press("Enter");
  await expect(resetMenu(page, "m")).toContainText("many_e::v25");
});

test("the reset menu shows that the edit changes other uses of the same register", async ({
  page,
}) => {
  await open(page, TEXT);
  await registerIn(page, "CFG").click();
  await openUnassignedReset(page, "mode");
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(strip(page)).toContainText("port_t × 2");
  await page.getByRole("menuitem", { name: /rate_e::slow/u }).click();
  await expect(box(page, "mode reset")).toHaveValue("0x0");
  await page.getByRole("button", { name: "Next register", exact: true }).click();
  await expect(box(page, "Register name")).toHaveValue("STAT");
  await expect(resetMenu(page, "mode")).toContainText("rate_e::slow");
});

test("a signal reset stays distinct from no reset and from zero", async ({ page }) => {
  const text = "addrmap top { signal {} rst; reg { field { reset = rst; } P; } CTRL; };\n";
  await open(page, text);
  await registerIn(page, "CTRL").click();
  const reset = box(page, "P reset");
  await expect(reset).toHaveAttribute("placeholder", "rst");
  await openUnassignedReset(page, "P");
  await page.getByRole("menuitem", { name: "Clear reset" }).click();
  await expect(reset).toHaveAttribute("placeholder", "—");
  await expect.poll(() => linesOf(page)).not.toContain("reset = rst");
  await page.keyboard.press("Control+z");
  await expect.poll(() => linesOf(page)).toBe(text);
  await reset.fill("0");
  await page.keyboard.press("Enter");
  await expect(reset).toHaveValue("0x0");
  await expect.poll(() => linesOf(page)).toContain("reset = 0x0");
});

test("a 128-bit member and its number keep every bit", async ({ page }) => {
  const raw = "FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF";
  const text = `enum wide_e { high = 128'h${raw}; };
addrmap top { reg { regwidth = 128; field { encode = wide_e; } F[128] = 128'h${raw}; } A; };
`;
  await open(page, text);
  await registerIn(page, "A").click();
  const picker = resetMenu(page, "F");
  await picker.click();
  const high = page.getByRole("menuitem", { name: /wide_e::high/u });
  await expect(high).toBeVisible();
  expect(await high.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await high.click();
  await expect
    .poll(() => linesOf(page))
    .toBe(text.replace(`F[128] = 128'h${raw}`, "F[128] = bit'(wide_e::high)"));
  const reset = box(page, "F reset");
  await expect(reset).toHaveValue(`0x${raw}`);
  await picker.click();
  await page.getByRole("menuitem", { name: /Use number/u }).click();
  await expect.poll(() => linesOf(page)).toBe(text);
  await reset.fill("128'h10000000000000001");
  await page.keyboard.press("Enter");
  await expect(reset).toHaveValue("0x10000000000000001");
  await expect.poll(() => linesOf(page)).toContain("F[128] = 128'h10000000000000001;");
});

test("the reset menu can assign and edit an escaped local enum", async ({ page }) => {
  const text = `addrmap top {
  enum \\reg { \\field = 0; };
  reg {
    field {
      sw = rw; // access
    } F[2];
  } CTRL;
};
`;
  await open(page, text);
  await registerIn(page, "CTRL").click();
  const picker = await openUnassignedReset(page, "F");
  await page.getByRole("menuitem", { name: "Assign reg" }).click();
  await expect.poll(() => linesOf(page)).toContain("encode = \\reg;");
  await picker.click();
  await page.getByRole("menuitem", { name: /reg::field/u }).click();
  await expect.poll(() => linesOf(page)).toContain("reset = bit'(\\reg::\\field);");
  await picker.click();
  await page.getByRole("menuitem", { name: "Edit reg" }).click();
  await box(page, "Value 0").fill("2");
  await page.keyboard.press("Enter");
  await expect(box(page, "F reset")).toHaveValue("0x2");
  const final = await linesOf(page);
  expect(final).toContain("enum \\reg { \\field = 2; };");
  expect(final).toContain("sw = rw; // access");
});

test("vertical navigation leaves closed reset and decode menus closed", async ({ page }) => {
  await open(page, BINDINGS);
  await registerIn(page, "CTRL").click();
  const worker = page.workers()[0];
  if (!worker) throw new Error("Missing compiler");
  await worker.evaluate(() => {
    addEventListener("message", ({ data }: MessageEvent<{ about?: string }>) => {
      if (data.about === "resets") performance.mark("reset question");
    });
  });
  const requests = () =>
    worker.evaluate(() => performance.getEntriesByName("reset question").length);
  const flag = resetMenu(page, "flag"),
    mode = resetMenu(page, "mode");
  await flag.focus();
  for (const cached of [false, true]) {
    if (cached) {
      await page.keyboard.press("Space");
      await expect(page.getByRole("menu")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(flag).toBeFocused();
    }
    await page.keyboard.press("ArrowDown");
    await expect(mode).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(flag).toBeFocused();
    await expect(page.getByRole("menu")).toHaveCount(0);
    expect(await requests()).toBe(cached ? 1 : 0);
  }
  await registerIn(page, "CTRL").focus();
  await page.keyboard.press("d");
  const decoded = page.getByRole("button", { name: /^flag value enum/u });
  await decoded.focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("button", { name: /^mode value enum/u })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(decoded).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(box(page, "state value")).toBeFocused();
  await expect(page.getByRole("menu")).toHaveCount(0);
  expect(await linesOf(page)).toBe(BINDINGS);
});

test("the row that opened the enum form takes focus when properties close", async ({ page }) => {
  await open(page, BINDINGS);
  await registerIn(page, "CTRL").click();
  const picker = resetMenu(page, "mode");
  for (const name of ["Edit mode_e", "New enum"]) {
    await picker.click();
    await page.getByRole("menuitem", { name }).click();
    await expect(box(page, "Enum name")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(encode(page)).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(picker).toBeFocused();
  }
});

test("a local reset and a shared encoding show their own scope", async ({ page }) => {
  const text = `enum mode_e { off = 0; on = 1; };
enum alt_e { a = 0; b = 1; };
reg port_t { field { encode = mode_e; } mode[2] = 0; };
addrmap top { port_t CFG; port_t STAT; port_t AUX; CFG.mode->reset = 1; };
`;
  await open(page, text);
  await registerIn(page, "CFG").click();
  await resetMenu(page, "mode").click();
  for (const name of [/Assign alt_e/u, /Remove encoding/u]) {
    await expect(page.getByRole("menuitem", { name })).toContainText("port_t × 3");
  }
  await expect(strip(page)).not.toContainText("port_t");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Next register", exact: true }).click();
  await expect(box(page, "Register name")).toHaveValue("STAT");
  await resetMenu(page, "mode").click();
  await expect(strip(page)).toContainText("port_t × 2");
});

test("the encoded members stay in view before a long list of assignments", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 850 });
  const enums = Array.from({ length: 12 }, (_, i) => `enum mode${i}_e { off = 0; on = 1; };`).join(
    "\n",
  );
  await open(
    page,
    `${enums}\naddrmap top {reg { field { encode = mode11_e; } F[2] = 1; } CTRL; };`,
  );
  await registerIn(page, "CTRL").click();
  await resetMenu(page, "F").click();
  await expect(page.getByRole("menuitem", { name: /mode11_e::on/u })).toBeInViewport({ ratio: 1 });
});

test("an equal name and value in a new scope bind the chosen declaration", async ({ page }) => {
  const text = `enum mode_e { off = 0; on = 1; };
addrmap top {
  default reset = mode_e::on;
  reg {
    enum mode_e { off = 0; on = 1; };
    field {} F[2];
  } CTRL;
};
`;
  await open(page, text);
  await registerIn(page, "CTRL").click();
  await box(page, "F reset").focus();
  const picker = resetMenu(page, "F");
  await picker.focus();
  expect(await linesOf(page)).toBe(text);
  await picker.click();
  await page.getByRole("menuitem", { name: /mode_e::on/u }).click();
  await expect
    .poll(() => linesOf(page))
    .toBe(text.replace("field {}", "field { reset = bit'(mode_e::on); }"));
  await page.keyboard.press("Control+z");
  await expect.poll(() => linesOf(page)).toBe(text);
});

const MANY =
  Array.from({ length: 32 }, (_, index) => {
    const members = Array.from(
      { length: 36 },
      (__, ordinal) => `op${index}_${ordinal} = ${ordinal};`,
    );
    return `enum ops${index}_e { ${members.join(" ")} };`;
  }).join("\n") +
  "\naddrmap top { reg { field {} plain[8]; field { encode = ops31_e; } opcode[8]; } CTRL; };\n";

test("a large reset menu finds a distant member or encoding and Escape returns to the row", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 850 });
  await open(page, MANY);
  await registerIn(page, "CTRL").click();
  const picker = await openUnassignedReset(page, "plain");
  const filter = page.getByRole("searchbox", { name: "Filter" });
  await expect(filter).toBeVisible();
  await page.keyboard.type("op29_34");
  await expect(filter).toHaveValue("op29_34");
  await page.keyboard.press("Escape");
  await expect(filter).toHaveValue("");
  await page.keyboard.press("Escape");
  await expect(picker).toBeFocused();
  await expect(page.getByRole("button", { name: "Undo", exact: true })).toBeDisabled();
  await picker.click();
  await expect(filter).toBeVisible();
  await page.keyboard.type("op29_34");
  await page.keyboard.press("Enter");
  await expect(picker).toContainText("ops29_e::op29_34");
  await expect(box(page, "plain reset")).toBeFocused();
  await expect.poll(() => exportedSource(page)).toContain("reset = bit'(ops29_e::op29_34);");
  await picker.click();
  await expect(page.getByRole("menuitem", { name: /ops29_e::op29_34/u })).toBeInViewport();
  await page.getByRole("button", { name: "Assign", exact: true }).click();
  await page.keyboard.type("ops28_e");
  await expect(filter).toHaveValue("ops28_e");
  await page.getByRole("menuitem", { name: "Assign ops28_e" }).click();
  await expect.poll(() => exportedSource(page)).toContain("encode = ops28_e;");
  await expect(picker).toContainText("ops29_e::op29_34");
});

test("typing from a middle page button keeps the whole filter and searches all pages", async ({
  page,
}) => {
  await open(page, MANY);
  await registerIn(page, "CTRL").click();
  const picker = await openUnassignedReset(page, "plain");
  const next = page.getByRole("button", { name: "Next page" });
  await next.click();
  await expect(next).toBeFocused();
  await page.keyboard.type("op31_22");
  await expect(page.getByRole("searchbox", { name: "Filter" })).toHaveValue("op31_22");
  await page.keyboard.press("Enter");
  await expect(picker).toContainText("ops31_e::op31_22");
});

test("large lists can be paged with the pointer, including in Decode", async ({ page }) => {
  await page.clock.install({ time: 0 });
  await open(page, MANY);
  await registerIn(page, "CTRL").click();
  const picker = resetMenu(page, "opcode");
  await picker.click();
  const first = page.getByRole("menuitem", { name: /ops31_e::op31_0\b/u });
  await expect(first).toBeInViewport();
  const next = page.getByRole("button", { name: "Next page" });
  await next.click();
  await expect(first).toHaveCount(0);
  await page.getByRole("button", { name: "Previous page" }).click();
  await expect(first).toBeVisible();
  await page.getByRole("button", { name: "Assign", exact: true }).click();
  await next.click();
  await page.getByRole("menuitem", { name: "Assign ops30_e", exact: true }).click();
  await expect(picker).toContainText("ops30_e");
  const expected = MANY.replace("encode = ops31_e;", "encode = ops30_e;");
  expect(await exportedSource(page)).toBe(expected);
  await registerIn(page, "CTRL").focus();
  await page.keyboard.press("d");
  await page.getByRole("button", { name: /^opcode value enum/u }).click();
  await expect(page.getByRole("button", { name: "Assign", exact: true })).toHaveCount(0);
  await next.click();
  // A button transition can keep the closing menu mounted through the next open.
  await page.clock.pauseAt(60_000);
  await page.getByRole("menu").evaluate((menu) => {
    menu.addEventListener("click", () => menu.animate({ opacity: [1, 0.9] }, Infinity), {
      capture: true,
      once: true,
    });
  });
  await page.getByRole("menuitem", { name: /op30_25/u }).click();
  await expect(box(page, "opcode value")).toHaveValue("0x19");
  await page.getByRole("button", { name: /^opcode value enum/u }).click();
  await page.clock.resume();
  await expect(page.getByRole("menuitem", { name: /op30_25/u })).toBeInViewport();
  await page.keyboard.press("Escape");
  expect(await exportedSource(page)).toBe(expected);
});

test("a member named CLEAR wins over actions or substrings, and empty results do nothing", async ({
  page,
}) => {
  const members = Array.from({ length: 24 }, (_, i) => `clear${i} = ${i};`).join(" ");
  const text = `enum status_e { ${members} CLEAR = 31; };
enum alternate_e { off = 0; };
addrmap top { reg { field { encode = status_e; } F[8] = 0; } CTRL; };
`;
  await open(page, text);
  await registerIn(page, "CTRL").click();
  const picker = resetMenu(page, "F");
  const filter = page.getByRole("searchbox", { name: "Filter" });
  await picker.click();
  await expect(filter).toBeVisible();
  await page.keyboard.type("clear");
  await expect(page.getByRole("menuitem").first()).toContainText("status_e::CLEAR");
  await page.keyboard.press("Enter");
  await expect(picker).toContainText("status_e::CLEAR");
  await picker.click();
  await expect(filter).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(filter).toBeFocused();
  await page.keyboard.press("Tab");
  const assign = page.getByRole("button", { name: "Assign", exact: true });
  await expect(assign).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(assign).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Shift+Tab");
  await expect(filter).toBeFocused();
  await page.keyboard.type("missing");
  await expect(page.getByRole("menuitem")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(filter).toBeFocused();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(assign).toHaveAttribute("aria-pressed", "false");
  await page.keyboard.press("Escape");
  await expect(picker).toBeFocused();
  await expect
    .poll(() => linesOf(page))
    .toBe(text.replace("F[8] = 0", "F[8] = bit'(status_e::CLEAR)"));
});

test("large Properties choices keep enum actions on page one and out of searches", async ({
  page,
}) => {
  await open(page, MANY);
  await openProperties(page, "CTRL", "opcode");
  await encode(page).click();
  for (const name of ["New enum", "Edit ops31_e", "None"]) {
    await expect(page.getByRole("menuitem", { name, exact: true })).toBeInViewport();
  }
  const filter = page.getByRole("searchbox", { name: "Filter" });
  await filter.fill("None");
  await page.keyboard.press("Enter");
  await expect(filter).toBeFocused();
  await expect(page.getByRole("menuitem")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("menuitem", { name: "None", exact: true }).click();
  await expect
    .poll(() => exportedSource(page))
    .toBe(MANY.replace("field { encode = ops31_e; }", "field {}"));
});

// Let the compiler answer, but hold its replies until the last keystroke.
async function holdReplies(page: Page) {
  const [worker] = page.workers();
  if (!worker) throw new Error("Missing compiler");
  const release = await worker.evaluateHandle(() => {
    const post = postMessage;
    const queue: (() => void)[] = [];
    globalThis.postMessage = (...args: unknown[]) => {
      queue.push(() => {
        Reflect.apply(post, globalThis, args);
      });
    };
    return () => {
      globalThis.postMessage = post;
      for (const send of queue) send();
    };
  });
  return () => release.evaluate((send) => send());
}

const SIX = `enum mode_e { a0 = 0; a1 = 1; a2 = 2; a3 = 3; b4 = 4; b5 = 5; };
addrmap top { reg { field {} F[4] = 1; } CTRL; };
`;

for (const { name, text, field, keys } of [
  { name: "keyboard", text: SIX, field: "F", keys: ["Enter", "b"] },
  { name: "row boundary", text: SIX, field: "F", keys: ["Enter", "b", "ArrowDown"] },
  { name: "pointer", text: SIX, field: "F", keys: ["Click", "ArrowUp", "b", "Click"] },
  {
    name: "adjacent field",
    text: SIX.replace("F[4] = 1;", "F[4] = 1; field {} G[4] = 1;"),
    field: "G",
    keys: ["Enter", "ArrowDown", "b", "Space", "Enter"],
  },
]) {
  test(`a reset search before the worker replies selects the member, never Clear (${name})`, async ({
    page,
  }) => {
    await page.clock.install({ time: 0 });
    await open(page, text);
    await registerIn(page, "CTRL").click();
    const picker = resetMenu(page, field);
    await picker.focus();
    await page.clock.pauseAt(60_000);
    const release = await holdReplies(page);
    for (const key of keys) {
      if (key === "Click") await picker.click();
      else await page.keyboard.press(key);
    }
    await expect(picker).toBeFocused();
    const menu = page.getByRole("menu");
    await expect(menu).toHaveCount(0);
    await release();
    await expect(menu).toBeVisible();
    await page.clock.runFor(100);
    await expect(page.getByRole("menuitem", { name: /mode_e::b4/u })).toBeFocused();
    await page.keyboard.press("Enter");
    await page.clock.resume();
    await expect
      .poll(() => linesOf(page))
      .toBe(text.replace(`${field}[4] = 1`, `${field}[4] = bit'(mode_e::b4)`));
  });
}

test("keyboard filter input spans the worker reply and the first frame", async ({ page }) => {
  const members = Array.from(
    { length: 100 },
    (_, i) => `op_${String(i).padStart(3, "0")} = ${i};`,
  ).join(" ");
  const text = `enum mode_e { ${members} };
addrmap top { reg { field { encode = mode_e; } F[8] = 1; } CTRL; };
`;
  await page.clock.install({ time: 0 });
  await open(page, text);
  await registerIn(page, "CTRL").click();
  const picker = resetMenu(page, "F");
  await picker.focus();
  await page.clock.pauseAt(60_000);
  const release = await holdReplies(page);
  await page.keyboard.press("Space");
  await page.keyboard.type("/op_09x");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Backspace");
  const filter = page.getByRole("searchbox", { name: "Filter" });
  await expect(filter).toHaveCount(0);
  await release();
  await expect(filter).toBeVisible();
  await page.clock.runFor(100);
  await expect(filter).toBeFocused();
  await expect(filter).toHaveValue("op_09");
  await page.keyboard.press("9");
  await page.keyboard.press("Enter");
  await page.clock.resume();
  await expect
    .poll(() => linesOf(page))
    .toBe(text.replace("F[8] = 1", "F[8] = bit'(mode_e::op_099)"));
});

test("keyboard encode search before the worker replies picks the first matching type", async ({
  page,
}) => {
  const text = `enum alpha_e { a0 = 0; };
enum clock_e { c0 = 0; };
enum count_e { k0 = 0; };
addrmap top { reg { field {} F[2]; } CTRL; };
`;
  await page.clock.install({ time: 0 });
  await open(page, text);
  await page.clock.pauseAt(60_000);
  const release = await holdReplies(page);
  await openProperties(page, "CTRL", "F");
  await encode(page).focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.type("/c");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await release();
  await expect(page.getByRole("menu")).toBeVisible();
  await page.clock.runFor(100);
  await expect(page.getByRole("menuitem", { name: "clock_e", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await page.clock.resume();
  await expect
    .poll(() => linesOf(page))
    .toBe(text.replace("field {}", "field { encode = clock_e; }"));
});

test("modified trigger keys leave the reset picker closed", async ({ page }) => {
  await open(page, SIX);
  await registerIn(page, "CTRL").click();
  const picker = resetMenu(page, "F");
  await picker.focus();
  for (const key of ["Shift+ArrowDown", "Alt+ArrowDown", "Control+Enter", "Meta+ArrowUp"]) {
    await page.keyboard.press(key);
    await expect(picker).toBeFocused();
  }
  await expect(page.getByRole("menu")).toHaveCount(0);
  expect(await linesOf(page)).toBe(SIX);
});

test("a canceled keyboard search stays closed and cached choices respect later movement", async ({
  page,
}) => {
  await page.clock.install({ time: 0 });
  await open(page, SIX);
  await registerIn(page, "CTRL").click();
  const picker = resetMenu(page, "F");
  await picker.focus();
  await page.clock.pauseAt(60_000);
  const release = await holdReplies(page);
  await page.keyboard.press("Enter");
  await page.keyboard.press("b");
  await page.keyboard.press("Escape");
  await release();
  const menu = page.getByRole("menu");
  await page.clock.runFor(100);
  await expect(menu).toHaveCount(0);
  await expect(picker).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toBeVisible();
  await page.keyboard.press("z");
  await page.clock.runFor(100);
  await expect(menu).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker).toBeFocused();
  await page.keyboard.press("Space");
  await expect(menu).toBeVisible();
  await page.keyboard.press("b");
  await page.keyboard.press("ArrowDown");
  await page.clock.runFor(100);
  await expect(page.getByRole("menuitem", { name: /mode_e::b5/u })).toBeFocused();
  await page.keyboard.press("Enter");
  await page.clock.resume();
  await expect.poll(() => linesOf(page)).toBe(SIX.replace("F[4] = 1", "F[4] = bit'(mode_e::b5)"));
});

test("small reset menus ignore action initials and unmatched keys until explicit selection", async ({
  page,
}) => {
  await page.clock.install({ time: 0 });
  await open(page, BINDINGS);
  await registerIn(page, "CTRL").click();
  const picker = resetMenu(page, "flag");
  // A visible menu must own the keys even before the next animation frame.
  await page.clock.pauseAt(60_000);
  for (const letter of ["c", "u", "r", "z"]) {
    await picker.click();
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press(letter);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(picker).toBeFocused();
  }
  await page.clock.resume();
  expect(await linesOf(page)).toBe(BINDINGS);
  await picker.click();
  const clear = page.getByRole("menuitem", { name: "Clear reset" });
  await clear.focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await expect(clear).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => linesOf(page)).toContain("flag[2];");
});

const PAGES =
  "enum first_e { ready1_extra = 0; };\n" +
  Array.from({ length: 18 }, (_, i) => `enum e${i}_t { ready${i} = 0; };`).join("\n") +
  "\naddrmap top { reg { field {} mode[2]; } CTRL; };\n";

for (const route of ["Tab", "PageDown", "Next page", "pointer"]) {
  test(`the menu keeps focus at the page boundary via ${route}`, async ({ page }) => {
    await open(page, PAGES);
    await registerIn(page, "CTRL").click();
    const picker = await openUnassignedReset(page, "mode");
    const menu = page.getByRole("menu");
    const filter = page.getByRole("searchbox", { name: "Filter" });
    const next = menu.getByRole("button", { name: "Next page", exact: true });
    await expect(filter).toBeVisible();
    if (route === "Tab") {
      await page.keyboard.press("Shift+Tab");
      await expect(menu.getByRole("menuitem").first()).toBeFocused();
      await next.focus();
      await page.keyboard.press("Tab");
      await expect(menu.locator(":focus")).toHaveCount(1);
      await filter.focus();
      await page.keyboard.press("Shift+Tab");
      await expect(menu.locator(":focus")).toHaveCount(1);
      await page.keyboard.press("z");
      await expect(filter).toHaveValue("z");
      await expect(box(page, "mode name")).toHaveValue("mode");
      await page.keyboard.press("Escape");
    } else {
      const place = await menu.boundingBox();
      if (route === "PageDown") {
        await menu.getByRole("menuitem", { name: /^e8_t::ready8\b/u }).focus();
        await page.keyboard.press("PageDown");
      } else if (route === "pointer") {
        await next.click();
      } else {
        await next.focus();
        await page.keyboard.press("Enter");
      }
      await expect(next).toBeDisabled();
      await expect(filter).toBeFocused();
      expect(await menu.boundingBox()).toEqual(place);
      await page.keyboard.press("ArrowDown");
      await expect(menu.getByRole("menuitem").first()).toBeFocused();
      if (route === "Next page") await page.keyboard.press("PageUp");
      else await menu.getByRole("button", { name: "Previous page", exact: true }).click();
      await expect(next).toBeEnabled();
      await expect(filter).toBeFocused();
      expect(await menu.boundingBox()).toEqual(place);
    }
    await page.keyboard.press("Escape");
    await expect(picker).toBeFocused();
    await expect(menu).toHaveCount(0);
    expect(await linesOf(page)).toBe(PAGES);
  });
}

test("typing after visiting a result refines the existing filter", async ({ page }) => {
  await open(page, PAGES);
  await registerIn(page, "CTRL").click();
  await openUnassignedReset(page, "mode");
  const filter = page.getByRole("searchbox", { name: "Filter" });
  await filter.fill("ready1");
  await expect(page.getByRole("menuitem").first()).toContainText("e1_t::ready1");
  await expect(page.getByRole("menu").getByRole("separator")).toHaveCount(0);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("7");
  await expect(filter).toHaveValue("ready17");
  await page.keyboard.press("Enter");
  await expect.poll(() => linesOf(page)).toContain("reset = bit'(e17_t::ready17)");
});
