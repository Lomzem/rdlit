import { expect, type Page } from "@playwright/test";
import { box, open, registerIn, strip, test, textOf } from "./chip.ts";

const TWO_FIELDS = `addrmap top {
  reg {
    field { sw = w; hw = r; reset = 0x0; } FIELD_0[0:0];
    field { sw = rw; hw = rw; reset = 0x0; } FIELD_1[1:1];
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
  return page.locator('[data-panel], [role="toolbar"][aria-label="Actions"]').evaluateAll((areas) =>
    areas.flatMap((area) => {
      const { left, right } = area.getBoundingClientRect();
      const parts = area.querySelectorAll("button, input, select, .line > span:first-child");
      return [...parts]
        .filter((part) => {
          const bounds = part.getBoundingClientRect();
          return (
            bounds.width > 0 &&
            (bounds.left < Math.max(left, 0) - 0.5 ||
              bounds.right > Math.min(right, innerWidth) + 0.5)
          );
        })
        .map((part) => part.getAttribute("aria-label") ?? part.textContent.trim());
    }),
  );
}

test("the narrow editor names the full register and labels both pane buttons", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const name = "PERIPHERAL_CONFIGURATION_CONTROL_REGISTER_0";
  await open(page, TWO_FIELDS.replace("foo", name));
  await registerIn(page, name).press("Enter");
  await expect(page.getByRole("heading", { level: 1, name, exact: true })).toBeVisible();
  const actions = page.getByRole("toolbar", { name: "Actions" });
  for (const label of ["Properties", "Declaration"]) {
    await expect(actions.getByRole("button", { name: label })).toHaveText(label, {
      useInnerText: true,
    });
  }
  const rows = await actions
    .getByRole("button")
    .evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().top));
  expect(new Set(rows).size).toBe(1);
  expect(await clippedIn(page)).toEqual([]);
});

test("the diagram edits the selected field unless a specific segment is clicked", async ({
  page,
}) => {
  await open(page, TWO_FIELDS);
  const diagram = registerIn(page, "foo");
  await diagram.press("Enter");
  await diagram.press("Space");
  await expect(box(page, "FIELD_1 name")).toBeFocused();
  await diagram.locator('[data-field="1"]').click();
  await expect(box(page, "FIELD_0 name")).toBeFocused();
  await diagram.click();
  await expect(box(page, "FIELD_0 name")).toBeFocused();
  await diagram.press("Enter");
  await expect(box(page, "FIELD_0 name")).toBeFocused();
});

test("changing fields commits complete enums and discards incomplete ones", async ({ page }) => {
  await inspectFirstField(page);
  const panel = page.getByRole("group", { name: "Field properties" });
  await expect(panel.locator("button[aria-current=true]")).toHaveText("Field FIELD_1");
  await expect(strip(page)).toContainText("Mask 0x00000002");

  await page.getByRole("button", { name: /^Enum encoding\b/u }).click();
  await page.getByRole("menuitem", { name: "New enum", exact: true }).click();
  await box(page, "Enum name").fill("foo_e");
  await box(page, "Value 0 name").fill("f");
  await box(page, "Value 1 name").fill("b");

  await box(page, "FIELD_0 reset").click();
  await expect(page.getByRole("group", { name: "Enum" })).toHaveCount(0);
  await expect(panel.locator("button[aria-current=true]")).toHaveText("Field FIELD_0");
  await expect(page.locator("[data-row='1']")).toHaveAttribute("aria-current", "true");
  await expect(strip(page)).toContainText("Mask 0x00000001");
  await expect.poll(() => textOf(page)).toContain("enum foo_e");
  await expect(panel.locator("button[aria-current=true]")).toHaveText("Field FIELD_0");

  await page.getByRole("button", { name: /^Enum encoding\b/u }).click();
  await page.getByRole("menuitem", { name: "New enum", exact: true }).click();
  await box(page, "Value 0 name").fill("only_one");
  await box(page, "FIELD_1 reset").click();
  await expect(page.getByRole("group", { name: "Enum" })).toHaveCount(0);
  await expect(panel.locator("button[aria-current=true]")).toHaveText("Field FIELD_1");
  await expect(page.locator("[data-row='0']")).toHaveAttribute("aria-current", "true");
  await expect(strip(page)).toContainText("Mask 0x00000002");
});

test("Enter on the last field dismisses its inspector until explicitly reopened", async ({
  page,
}) => {
  await open(page, TWO_FIELDS);
  await registerIn(page, "foo").click();
  await box(page, "FIELD_0 name").click();
  await page.getByRole("button", { name: "Properties", exact: true }).click();
  await expect(page.locator("[data-panel]")).toBeVisible();

  await box(page, "FIELD_0 name").click();
  await page.keyboard.press("Enter");
  await expect(registerIn(page, "foo")).toBeFocused();
  await expect(page.locator("[data-panel]")).toHaveCount(0);

  await page.keyboard.press("Enter");
  await expect(box(page, "FIELD_0 name")).toBeFocused();
  await expect(page.locator("[data-panel]")).toHaveCount(0);

  await box(page, "FIELD_1 name").click();
  await expect(page.locator("[data-panel]")).toHaveCount(0);
  await page.getByRole("button", { name: "Properties", exact: true }).click();
  await expect(page.locator("[data-panel] button[aria-current=true]")).toHaveText("Field FIELD_1");
});

async function inspectFirstField(page: Page) {
  await open(page, TWO_FIELDS);
  await registerIn(page, "foo").click();
  await box(page, "FIELD_1 name").click();
  await page.getByRole("button", { name: "Properties", exact: true }).click();
}

test("Declaration keeps an invalid field identifier in Properties until it is corrected", async ({
  page,
}) => {
  await inspectFirstField(page);
  const identifier = box(page, "Identifier");
  const declaration = page.getByRole("button", { name: "Declaration" });
  await identifier.fill("9BAD");
  await expect(identifier).toHaveAttribute("aria-invalid", "true");
  await declaration.click();
  await expect(identifier).toHaveValue("9BAD");
  await expect(identifier).toBeFocused();
  await expect(identifier).toBeInViewport({ ratio: 1 });
  await expect(identifier).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#declaration")).toHaveCount(0);

  await identifier.fill("READY");
  await declaration.click();
  await expect(page.locator("#declaration")).toContainText("READY[1:1]");
  await expect(page.locator("[data-panel]")).toHaveCount(0);
  await expect(box(page, "READY name")).toHaveValue("READY");
});

for (const [action, original, next] of [
  ["Register properties", "FIELD_1", "foo"],
  ["Field FIELD_1", "foo", "FIELD_1"],
  ["Close", "FIELD_1", undefined],
] as const) {
  test(`Properties keeps an invalid identifier on ${action} until Escape`, async ({ page }) => {
    await inspectFirstField(page);
    if (original === "foo") await page.getByRole("button", { name: "Register properties" }).click();
    const identifier = box(page, "Identifier");
    const button = page.getByRole("button", { name: action, exact: true });
    await identifier.fill("9bad");
    await button.click();
    await expect(identifier).toBeFocused();
    await expect(identifier).toBeInViewport({ ratio: 1 });
    await expect(identifier).toHaveValue("9bad");
    await expect(identifier).toHaveAttribute("aria-invalid", "true");

    await page.keyboard.press("Escape");
    await expect(identifier).toHaveValue(original);
    await identifier.fill("READY");
    await button.click();
    if (next) await expect(identifier).toHaveValue(next);
    else await expect(identifier).toBeHidden();
    await expect.poll(() => textOf(page)).toBe(TWO_FIELDS.replace(original, "READY"));
  });
}

async function draftEnum(page: Page) {
  await page.getByRole("button", { name: /^Enum encoding\b/u }).click();
  await page.getByRole("menuitem", { name: "New enum", exact: true }).click();
  await box(page, "Enum name").fill("flag_e");
  await box(page, "Value 0 name").fill("off");
  await box(page, "Value 1 name").fill("on");
}

for (const at of ["register name", "register button", "register button beside source"]) {
  test(`Escape at the ${at} cancels a complete enum before closing properties`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await inspectFirstField(page);
    if (at === "register button beside source") await page.keyboard.press("Control+e");
    await draftEnum(page);
    if (at === "register name") await box(page, "Register name").click();
    else await registerIn(page, "foo").focus();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("group", { name: "Enum" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Enum encoding\b/u })).toBeFocused();
    if (at === "register button beside source") await page.keyboard.press("Control+e");
    await box(page, "FIELD_0 name").click();
    expect(await textOf(page)).not.toContain("flag_e");
  });
}

test("Escape from a field cell reverts draft first, then closes Properties while keeping field focus", async ({
  page,
}) => {
  await inspectFirstField(page);

  await box(page, "FIELD_1 reset").click();
  await page.keyboard.type("0x1");
  await page.keyboard.press("Escape");
  await expect(box(page, "FIELD_1 reset")).toHaveValue("0x0");
  await expect(box(page, "FIELD_1 reset")).toBeFocused();
  await expect(page.locator("[data-panel]")).toBeVisible();

  await page.keyboard.press("Escape");
  await expect(page.locator("[data-panel]")).toHaveCount(0);
  await expect(box(page, "FIELD_1 reset")).toBeFocused();
});

test("side-by-side source caret navigation leaves EnumForm and closes field panel on register line", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await inspectFirstField(page);
  await page.keyboard.press("Control+e");
  await page.getByRole("button", { name: /^Enum encoding\b/u }).click();
  await page.getByRole("menuitem", { name: "New enum", exact: true }).click();
  await box(page, "Enum name").fill("beside_e");
  await box(page, "Value 0 name").fill("a");

  await page.locator(".cm-line", { hasText: "FIELD_0" }).click();
  await expect(page.locator("[data-panel] button[aria-current=true]")).toHaveText("Field FIELD_0");
  await expect(page.getByRole("group", { name: "Enum" })).toHaveCount(0);

  await page.locator(".cm-line", { hasText: "FIELD_1" }).click();
  await expect(page.locator("[data-panel] button[aria-current=true]")).toHaveText("Field FIELD_1");
  await expect(page.getByRole("group", { name: "Enum" })).toHaveCount(0);

  await page.locator(".cm-line", { hasText: "reg {" }).first().click();
  await expect(page.locator("[data-panel]")).toHaveCount(0);
  await page.locator(".cm-line", { hasText: "FIELD_0" }).click();
  await expect(page.locator("[data-panel]")).toHaveCount(0);
});

for (const visit of ["foo", "NEXT", "NEXT bits", "ArrowDown"]) {
  test(`visiting ${visit} above the source preserves the field and its unsubmitted enum`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 960, height: 900 });
    await inspectFirstField(page);
    await draftEnum(page);
    const incomplete = visit === "ArrowDown";
    if (incomplete) await box(page, "Value 1 name").fill("");
    await page.keyboard.press("Control+e");
    const source = page.getByRole("textbox", { name: "SystemRDL" });
    await expect(source).toBeFocused();
    const next = registerIn(page, "NEXT");
    if (visit === "ArrowDown") {
      await registerIn(page, "foo").focus();
      await page.keyboard.press("ArrowDown");
      await expect(next).toBeFocused();
    } else if (visit === "NEXT bits") await next.locator("[data-field]").click();
    else await registerIn(page, visit).click();
    await expect(source).not.toContainText("flag_e");
    await page.keyboard.press("Control+e");
    await expect(box(page, "Value 1 name")).toBeFocused();
    await expect(box(page, "Value 1 name")).toHaveValue(incomplete ? "" : "on");
    await expect(box(page, "Enum name")).toHaveValue("flag_e");
    await expect(page.locator("[data-panel] button[aria-current=true]")).toHaveText(
      "Field FIELD_1",
    );
    await page.keyboard.press("Escape");
    expect(await textOf(page)).toBe(TWO_FIELDS);
  });
}

test("widening after visiting another register leaves the enum on its original field", async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 900 });
  await inspectFirstField(page);
  await draftEnum(page);
  await page.keyboard.press("Control+e");
  await registerIn(page, "NEXT").click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.locator("[data-panel]")).toHaveCount(0);
  const lines = page.locator(".cm-line");
  await expect(lines.filter({ hasText: "FIELD_1" })).toContainText("encode = flag_e;");
  await expect(lines.filter({ hasText: "NEXT_F" })).not.toContainText("encode");
  await page.keyboard.press("Control+e");
  await box(page, "FIELD_1 name").click();
  await expect(page.locator("[data-panel]")).toHaveCount(0);
});

test("widening the source resumes inspection at the caret without a hidden draft", async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 900 });
  await inspectFirstField(page);
  await page.getByRole("button", { name: /^Enum encoding\b/u }).click();
  await page.getByRole("menuitem", { name: "New enum", exact: true }).click();
  await box(page, "Value 0 name").fill("incomplete");
  await page.keyboard.press("Control+e");
  await page.locator(".cm-line", { hasText: "FIELD_0" }).click();
  await page.setViewportSize({ width: 1440, height: 900 });
  const active = page.locator("[data-panel] button[aria-current=true]");
  await expect(active).toHaveText("Field FIELD_0");
  await page.locator(".cm-line", { hasText: "FIELD_1" }).click();
  await expect(active).toHaveText("Field FIELD_1");
  await expect(page.getByRole("group", { name: "Enum" })).toHaveCount(0);
});

for (const narrow of [false, true]) {
  test(`restoring the source selection finishes an enum on its own field ${narrow ? "after narrowing" : "beside the map"}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await inspectFirstField(page);
    await page.keyboard.press("Control+e");
    await page.locator(".cm-line", { hasText: "FIELD_0" }).click();
    await expect(page.locator("[data-panel] button[aria-current=true]")).toHaveText(
      "Field FIELD_0",
    );
    await draftEnum(page);
    if (narrow) {
      await page.setViewportSize({ width: 960, height: 900 });
      await expect(page.locator("[data-panel]")).toHaveCount(0);
      await page.locator(".cm-line", { hasText: "FIELD_1" }).click();
    }
    await page.keyboard.press("Control+e");
    await expect(page.locator("[data-panel] button[aria-current=true]")).toHaveText(
      "Field FIELD_1",
    );
    await page.getByRole("button", { name: "Declaration" }).click();
    const declaration = page.locator("#declaration");
    await expect(declaration).toContainText(/encode = flag_e;[^}]*\} FIELD_0/u);
    await expect(page.locator("[data-panel]")).toHaveCount(0);
    await page.getByRole("button", { name: "Properties", exact: true }).click();
    await expect(declaration).toHaveCount(0);
    await expect(page.getByRole("group", { name: "Enum" })).toHaveCount(0);
    const encode = page.getByRole("button", { name: /^Enum encoding\b/u });
    await expect(encode).not.toContainText("flag_e");
    await encode.click();
    await expect(page.getByRole("menuitem", { name: "flag_e", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(encode).toBeFocused();
    await box(page, "FIELD_0 name").click();
    await expect(page.getByRole("button", { name: /^Enum encoding\b/u })).toContainText("flag_e");
  });
}

test("leaving Changes after moving to the register in the source keeps field properties closed", async ({
  page,
}) => {
  await page.setViewportSize({ width: 960, height: 900 });
  await inspectFirstField(page);
  await page.keyboard.press("Control+e");
  await page.locator(".cm-line", { hasText: "reg {" }).first().click();
  const changes = page.getByRole("button", { name: "Changes", exact: true });
  await changes.click();
  await expect(changes).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Escape");
  await expect(registerIn(page, "foo")).toBeFocused();
  await box(page, "FIELD_0 name").click();
  await expect(page.getByRole("group", { name: "Field properties" })).toHaveCount(0);
});

test("a phone shows the full enum error and separates the mask and reset from the legend", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await open(
    page,
    `enum mode_e { idle = 0; active = 1; };
addrmap top { reg {
  field { sw = rw; encode = mode_e; reset = 1; } MODE[3:0];
} CFG; };`,
  );
  await registerIn(page, "CFG").click();
  await box(page, "MODE name").click();
  await page.getByRole("button", { name: "Properties", exact: true }).click();
  await page.getByRole("button", { name: /^Enum encoding\b/u }).click();
  await page.getByRole("menuitem", { name: "Edit mode_e" }).click();
  await box(page, "Enum name").fill("");
  await page.getByRole("button", { name: "Set", exact: true }).click();
  const form = page.getByRole("group", { name: "Enum" });
  await expect(form.getByRole("button", { name: "+ Value" })).toBeVisible();
  const error = form.getByRole("alert");
  await expect(error).toHaveText("Name required");
  expect.soft(await error.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
  const values = strip(page).getByText(/^0x[0-9a-f]{8}$/iu);
  await expect(values).toHaveCount(2);
  const bottom = await values.evaluateAll((items) =>
    Math.max(...items.map((el) => el.getBoundingClientRect().bottom)),
  );
  const legend = strip(page).getByText(/idle/u);
  expect(await legend.evaluate((el) => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(
    bottom,
  );
});

test("a 64-bit reset and mask stay inside the strip above the enum legend", async ({ page }) => {
  await open(
    page,
    `enum mode_e { idle = 0; active = 1; };
addrmap top { reg {
  regwidth = 64;
  field { sw = rw; encode = mode_e; reset = 1; } MODE[3:0];
  field { sw = rw; reset = 0xab; } HI[63:56];
} CFG; };`,
  );
  await registerIn(page, "CFG").click();
  await box(page, "MODE name").click();
  const footer = strip(page);
  const values = footer.getByText(/^0x[0-9a-f]{16}$/iu);
  const legend = footer.getByText(/idle/u);
  for (const width of [390, 320, 430, 540, 719]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(values).toHaveCount(2);
    await expect(legend).toBeVisible();
    const bounds = await footer.evaluate((el) => el.getBoundingClientRect());
    const top = await legend.evaluate((el) => el.getBoundingClientRect().top);
    for (const value of await values.evaluateAll((items) =>
      items.map((el) => el.getBoundingClientRect()),
    )) {
      expect.soft(value.left, `left at ${width}px`).toBeGreaterThanOrEqual(bounds.left);
      expect.soft(value.right, `right at ${width}px`).toBeLessThanOrEqual(bounds.right);
      expect.soft(value.bottom, `legend at ${width}px`).toBeLessThanOrEqual(top);
    }
  }
});

for (const [register, field] of [
  ["VERY_LONG_PERIPHERAL_CONFIGURATION_CONTROL_REGISTER_WITH_EVEN_MORE_WORDS", "mode_sel"],
  ["CTRL", LONG_FIELD],
] as const) {
  const short = field === LONG_FIELD ? register : field;
  test(`Properties beside Source shows the full name ${short}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await open(page, TWO_FIELDS.replace("foo", register).replace("FIELD_1", field));
    await registerIn(page, register).press("Enter");
    await page.keyboard.press("Control+e");
    await box(page, `${field} name`).click();
    await page.getByRole("button", { name: "Properties", exact: true }).click();
    const panel = page.getByRole("group", { name: "Field properties" });
    const scope = panel.getByRole("button").filter({ hasText: short });
    await expect(scope).toContainText(short, { useInnerText: true });
    expect(await scope.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    expect(await clippedIn(page)).toEqual([]);
  });
}

for (const width of [1440, 1100, 960, 390, 320]) {
  test.describe(`focused register at ${width} px`, () => {
    test.use({ viewport: { width, height: width === 320 ? 568 : 900 } });

    test("only the selected register appears as properties, enums and the declaration open", async ({
      page,
    }) => {
      await open(page, MULTI_FIELDS);
      const panel = page.locator("[data-panel]");
      const declaration = page.locator("#declaration");
      const properties = page.getByRole("button", { name: "Properties", exact: true });
      const table = page.getByRole("table", { name: "Fields" });

      for (const [reg, field, next] of [
        ["R2", "FIELD_1", "NEXT2"],
        ["R6", "MODE", "NEXT6"],
      ] as const) {
        await expect(registerIn(page, next)).toBeVisible();
        await registerIn(page, reg).click();
        await expect(box(page, "Register name")).toHaveValue(reg);
        await expect(registerIn(page, next)).toHaveCount(0);
        await expect(panel).toHaveCount(0);
        await expect(declaration).toHaveCount(0);
        await box(page, `${field} name`).click();
        await properties.click();
        await expect(panel).toHaveAccessibleName("Field properties");
        const identifier = box(page, "Identifier");
        await expect(identifier).toHaveValue(field);
        await expect(identifier).toBeInViewport({ ratio: 1 });
        const height = await table.evaluate((el) => el.getBoundingClientRect().height);

        await panel.getByRole("button", { name: "Register properties" }).click();
        await expect(panel).toHaveAccessibleName("Register properties");
        await expect(identifier).toHaveValue(reg);
        await expect(identifier).toBeInViewport({ ratio: 1 });
        expect(await table.evaluate((el) => el.getBoundingClientRect().height)).toBe(height);
        await panel.getByRole("button", { name: `Field ${field}`, exact: true }).click();
        await expect(identifier).toHaveValue(field);
        expect(await table.evaluate((el) => el.getBoundingClientRect().height)).toBe(height);

        await page.getByRole("button", { name: /^Enum encoding\b/u }).click();
        await page.getByRole("menuitem", { name: "New enum", exact: true }).click();
        await expect(box(page, "Enum name")).toBeInViewport({ ratio: 1 });
        expect(await clippedIn(page)).toEqual([]);
        await page.keyboard.press("Escape");
        await expect(page.getByRole("group", { name: "Enum" })).toHaveCount(0);
        await expect(panel).toBeVisible();

        await page.getByRole("button", { name: "Declaration" }).click();
        await expect(declaration).toContainText(`} ${reg} @`);
        await expect(declaration).toBeInViewport();
        await expect(panel).toHaveCount(0);
        await properties.click();
        await expect(declaration).toHaveCount(0);
        await expect(identifier).toHaveValue(field);
        await expect(identifier).toBeInViewport({ ratio: 1 });
        await page.keyboard.press("Escape");
        await expect(panel).toHaveCount(0);
        await expect(registerIn(page, next)).toHaveCount(0);
        await page.getByRole("button", { name: "Back to registers" }).click();
        await expect(registerIn(page, reg)).toBeFocused();
      }
    });

    test("a long field name keeps Close in place and both active effects fit", async ({ page }) => {
      await open(page, LONG_FIELD_TEXT);
      await registerIn(page, "CFG").click();

      await box(page, "SHORT name").click();
      await page.getByRole("button", { name: "Properties", exact: true }).click();
      const panel = page.locator("[data-panel]");
      const close = panel.getByRole("button", { name: "Close" });
      const shortClose = await close.boundingBox();

      await box(page, `${LONG_FIELD} name`).click();
      const fieldTab = panel.getByRole("button", { name: `Field ${LONG_FIELD}`, exact: true });
      await expect(fieldTab).toHaveAttribute("title", LONG_FIELD);
      await expect(fieldTab).toHaveCSS("text-overflow", "ellipsis");

      const longClose = await close.boundingBox();
      expect(longClose?.x).toBe(shortClose?.x);
      expect(longClose?.width).toBe(shortClose?.width);
      expect(await clippedIn(page)).toEqual([]);
      await page.getByRole("button", { name: "Decode", exact: true }).click();
      const word = box(page, "Hex value");
      await expect(word).toHaveValue("0x00000201");
      expect(await word.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
      await page.getByRole("button", { name: "Done", exact: true }).click();
      if (width < 720) {
        const remove = await panel.getByRole("button", { name: "Remove field" }).boundingBox();
        expect(
          (longClose?.x ?? 0) - (remove?.x ?? Infinity) - (remove?.width ?? 0),
        ).toBeGreaterThanOrEqual(8);
        expect(longClose?.width).toBeGreaterThanOrEqual(40);
        await draftEnum(page);
        const drop = await panel.getByRole("button", { name: "Remove off" }).boundingBox();
        expect(drop?.width).toBeGreaterThanOrEqual(36);
        expect(drop?.height).toBeGreaterThanOrEqual(36);
        await panel.getByRole("button", { name: "Remove off" }).click();
        await expect(box(page, "Value 0 name")).toHaveValue("on");
      }
    });
  });
}

test("hardware write enable follows the selected field's hardware access", async ({ page }) => {
  await inspectFirstField(page);
  const enable = page.getByRole("button", { name: "Hardware write enable" });
  await expect(enable).toBeEnabled();
  await box(page, "FIELD_0 name").click();
  await expect(enable).toBeDisabled();
  await box(page, "FIELD_1 name").click();
  const hardware = page.getByRole("combobox", { name: "FIELD_1 HW" });
  await hardware.selectOption("na");
  await expect(hardware).toHaveValue("na");
  await expect(enable).toBeDisabled();
  await page.getByRole("combobox", { name: "On write" }).press("Tab");
  await expect(page.getByRole("button", { name: "Counter" })).toBeFocused();
  await hardware.selectOption("w");
  await expect(enable).toBeEnabled();
  await enable.press("Space");
  await expect(enable).toHaveAttribute("aria-pressed", "true");
  await page.keyboard.press("Control+z");
  await expect(enable).toHaveAttribute("aria-pressed", "false");
});

test("a write-enable signal has a separate name and can be removed and restored", async ({
  page,
}) => {
  const text = `addrmap top {
  signal {} my_we;
  reg { field { sw = rw1; hw = rw; we = my_we; } F[3:0]; } CTRL;
};
`;
  await open(page, text);
  await registerIn(page, "CTRL").click();
  await box(page, "F name").click();
  await page.getByRole("button", { name: "Properties", exact: true }).click();
  const enable = page.getByRole("button", { name: "Hardware write enable", exact: true });
  await expect(enable).toHaveAttribute("aria-pressed", "mixed");
  await expect(enable).toHaveAccessibleDescription("my_we");
  await expect(enable.getByText("my_we", { exact: true })).toBeVisible();
  await enable.click();
  await expect(enable).toHaveAttribute("aria-pressed", "false");
  await expect.poll(() => textOf(page)).toBe(text.replace(" we = my_we;", ""));
  await page.keyboard.press("Control+z");
  await expect.poll(() => textOf(page)).toBe(text);
});

test("Tab keeps the field controls above the reset strip on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 730 });
  await inspectFirstField(page);
  await page.getByRole("combobox", { name: "On write" }).focus();
  const top = await strip(page).evaluate((el) => el.getBoundingClientRect().top);
  for (const name of ["Hardware write enable", "Counter", "Interrupt"]) {
    await page.keyboard.press("Tab");
    const button = page.getByRole("button", { name, exact: true });
    await expect(button).toBeFocused();
    await expect(button).toBeInViewport({ ratio: 1 });
    expect(await button.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
      top,
    );
  }
});

test("the register and field have independent identifiers, display names and descriptions", async ({
  page,
}) => {
  await inspectFirstField(page);
  const identifier = box(page, "Identifier");
  const display = box(page, "Display name");
  const description = box(page, "Description");
  await expect(identifier).toHaveValue("FIELD_1");
  await expect(display).toHaveValue("");
  await identifier.fill("EN");
  await identifier.press("Tab");
  await expect(display).toBeFocused();
  await display.fill("Enable DMA");
  await display.press("Tab");
  await expect(description).toBeFocused();
  await description.fill("Starts the engine");
  await description.press("Tab");
  await expect(page.getByRole("button", { name: /^Enum encoding\b/u })).toBeFocused();
  await expect(box(page, "EN name")).toBeVisible();
  await page.getByRole("button", { name: "Register properties" }).click();
  await expect(identifier).toHaveValue("foo");
  await expect(display).toHaveValue("");
  await expect(description).toHaveValue("");
  await identifier.fill("CTRL");
  await identifier.press("Tab");
  await display.fill("Control register");
  await display.press("Tab");
  await description.fill("Global control");
  await description.press("Tab");
  await expect(box(page, "Register name")).toHaveValue("CTRL");
  await page.getByRole("button", { name: "Field EN", exact: true }).click();
  await expect(identifier).toHaveValue("EN");
  await expect(display).toHaveValue("Enable DMA");
  await expect(description).toHaveValue("Starts the engine");
  await page.getByRole("button", { name: "Declaration" }).click();
  const source = page.locator("#declaration");
  await expect(source).toContainText('name = "Control register";');
  await expect(source).toContainText('desc = "Global control";');
  await expect(source).toContainText('name = "Enable DMA";');
  await expect(source).toContainText('desc = "Starts the engine";');
  await expect(source).toContainText("EN[1:1]");
  await expect(source).toContainText("CTRL @ 0x0;");
});

test("changing a shorthand read effect preserves the write effect and implicit access", async ({
  page,
}) => {
  await open(
    page,
    `addrmap top { reg {
    field { hw = r; rclr; onwrite = wzt; } MODE[3:0];
    field { sw = r; hw = w; counter; } COUNT[7:4];
    field { sw = w; hw = r; } WRITE[8:8];
    field { sw = na; hw = rw; } INTERNAL[9:9];
  } CTRL; };`,
  );
  await registerIn(page, "CTRL").click();
  await box(page, "MODE name").click();
  await page.getByRole("button", { name: "Properties", exact: true }).click();
  const read = page.getByRole("combobox", { name: "On read" });
  const write = page.getByRole("combobox", { name: "On write" });
  await expect(read).toHaveValue("rclr");
  await expect(write).toHaveValue("wzt");
  await read.selectOption({ label: "Set" });
  await expect(read).toHaveValue("rset");
  const declaration = page.getByRole("button", { name: "Declaration" });
  await declaration.click();
  const source = page.locator("#declaration");
  await expect(source).toContainText("onread = rset;");
  await expect(source).toContainText("onwrite = wzt;");
  await expect(source).not.toContainText("rclr;");
  await expect(source).not.toContainText("sw = rw;");
  const properties = page.getByRole("button", { name: "Properties", exact: true });
  await properties.click();
  await write.selectOption({ label: "Clear on 1" });
  await declaration.click();
  await expect(source).toContainText("onwrite = woclr;");
  await expect(source).toContainText("onread = rset;");
  await properties.click();
  await read.selectOption({ label: "Unchanged" });
  await declaration.click();
  await expect(source).not.toContainText("onread");
  await properties.click();
  await expect(write).toHaveValue("woclr");
  await box(page, "COUNT name").click();
  await expect(write).toBeDisabled();
  const counter = page.getByRole("button", { name: "Counter", exact: true });
  const interrupt = page.getByRole("button", { name: "Interrupt", exact: true });
  await expect(counter).toHaveAttribute("aria-pressed", "true");
  await expect(interrupt).toBeDisabled();
  await counter.click();
  await expect(interrupt).toBeEnabled();
  await interrupt.click();
  await expect(counter).toBeDisabled();
  await declaration.click();
  await expect(source).toContainText("intr");
  await properties.click();
  await box(page, "WRITE name").click();
  await expect(read).toBeDisabled();
  await expect(write).toBeEnabled();
  await box(page, "INTERNAL name").click();
  await expect(read).toBeDisabled();
  await expect(write).toBeDisabled();
});

for (const [width, height, count] of [
  [1440, 900, 32],
  [390, 844, 6],
  [320, 568, 6],
] as const) {
  test(`Actions stay in view when opening panels for ${count} fields at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    const fields = Array.from(
      { length: count },
      (_, bit) => `field { sw = rw; ${bit < 2 ? "encode = mode_e;" : ""} } F${bit}[${bit}:${bit}];`,
    ).join("\n");
    await open(page, `enum mode_e { off = 0; on = 1; }; addrmap top { reg { ${fields} } CFG; };`);
    await registerIn(page, "CFG").click();
    const actions = page.getByRole("toolbar", { name: "Actions" });
    await expect(actions).toBeInViewport({ ratio: 1 });
    const properties = actions.getByRole("button", { name: "Properties" });
    const declaration = actions.getByRole("button", { name: "Declaration" });
    await properties.click();
    await expect(box(page, "Identifier")).toBeInViewport({ ratio: 1 });
    await expect(declaration).toBeInViewport({ ratio: 1 });
    await declaration.click();
    await expect(page.getByLabel("Declaration")).toBeInViewport();
    await expect(properties).toBeInViewport({ ratio: 1 });
  });
}
