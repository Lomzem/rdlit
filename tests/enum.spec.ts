import { expect, type Page } from "@playwright/test";
import { box, open, registerIn, strip, test, textOf } from "./chip.ts";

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
  return page.getByRole("button", { name: /^encode/u });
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
      await expect(encode(page)).toHaveText("encode");
      const without = TEXT.replaceAll("rate_e", "speed_e").replace("fast", "quick");
      expect(inOneLine(await linesOf(page))).toBe(inOneLine(without));
    });
  });
}

test("Undo in the form takes back one word at a time, and then closes it", async ({ page }) => {
  await open(page, TEXT);
  await openProperties(page, "CFG", "mode");
  await choose(page, "New enum");
  await box(page, "Value 0 name").pressSequentially("off");
  await box(page, "Value 1 name").pressSequentially("on");
  await page.keyboard.press("Control+z");
  await expect(box(page, "Value 1 name")).toHaveValue("");
  await expect(box(page, "Value 0 name")).toHaveValue("off");
  await page.keyboard.press("Control+z");
  await expect(box(page, "Value 0 name")).toHaveValue("");
  await page.keyboard.press("Control+z");
  await expect(encode(page)).toBeVisible();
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

test("another register takes a whole form to the text, and drops a wrong one", async ({ page }) => {
  await open(page, TEXT);
  await openProperties(page, "CFG", "mode");
  await choose(page, "New enum");
  await box(page, "Value 0 name").fill("off");
  await registerIn(page, "CTRL").click();
  expect(await linesOf(page)).toBe(TEXT);

  await registerIn(page, "CFG").click();
  await choose(page, "New enum");
  await box(page, "Value 0 name").fill("off");
  await box(page, "Value 1 name").fill("on");
  await registerIn(page, "CTRL").click();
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
