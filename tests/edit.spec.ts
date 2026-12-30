import { expect, type Page } from "@playwright/test";
import {
  box,
  chip,
  editor,
  fieldIn,
  hold,
  holdReplies,
  open,
  registerIn,
  start,
  strip,
  test,
  textOf,
} from "./chip.ts";

const TEXT = `property doc_group { type = string[]; component = reg; };
reg queue_t {
  field { sw = rw; hw = r; } LEVEL[7:0] = 0x5; // the level
  field { sw = rw; hw = r; } FLAG[12:12] = 0x0;
};
addrmap top {
  queue_t Q0 @ 0x0;
  queue_t Q1 @ 0x4;
  queue_t Q2 @ 0x8;
  reg { doc_group = '{"Timer"}; field { sw = rw; hw = r; } run[0:0] = 0x0; } LOAD @ 0x10;
  reg { doc_group = '{"Timer"}; field { sw = rw; hw = r; } mode[3:0] = 0x2; } CTRL @ 0x14;
  reg { doc_group = '{"Clock"}; field { sw = rw; hw = r; } div[7:0] = 0x1; } DIV @ 0x20;
  Q1.LEVEL->reset = 0x9;
};
`;

const FIELD_TYPE = `reg f_t {
  field { sw = rw; hw = r; } low; field { sw = rw; hw = r; } high;
};`;

/** A macro makes one of the uses of `high`, so a new name cannot reach it. */
const MACRO_USE = `\`define HIGH high
${FIELD_TYPE}
addrmap top { f_t R; R.\`HIGH->reset = 0; };
`;

/** The bits that the bar of a register gives to its fields. */
function barOf(page: Page, name: string) {
  return registerIn(page, name)
    .locator(".block")
    .evaluateAll((blocks) =>
      blocks.map((block) => {
        const { gridColumnStart, gridColumnEnd } = getComputedStyle(block);
        return `${gridColumnStart} ${gridColumnEnd}`;
      }),
    );
}

test("a value shows at once, reaches the text with Enter, and is one step of undo", async ({
  page,
}) => {
  await open(page, TEXT);
  await registerIn(page, "Q0").click();
  await page.getByRole("button", { name: "Declaration" }).click();
  const declaration = page.getByLabel("Declaration");
  await box(page, "LEVEL reset").fill("18");
  await expect(strip(page)).toContainText("0x00000012");
  await expect(declaration).toContainText("LEVEL[7:0] = 0x12;");
  await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();
  await page.keyboard.press("Enter");
  await expect(registerIn(page, "Q0")).toBeFocused();
  await box(page, "FLAG name").fill("DONE");
  await expect(declaration).toContainText("DONE[12:12]");
  await page.keyboard.press("Escape");
  await expect(box(page, "FLAG name")).toHaveValue("FLAG");
  await expect(declaration).toContainText("FLAG[12:12]");
  await box(page, "FLAG name").fill("DONE");
  await page.keyboard.press("Enter");
  await expect(box(page, "LEVEL name")).toBeFocused();
  await expect(fieldIn(page, "DONE")).toBeVisible();
  const both = TEXT.replace("= 0x5", "= 0x12").replace("FLAG", "DONE");
  expect(await textOf(page)).toBe(both);

  await page.keyboard.press("Control+z");
  await expect(fieldIn(page, "FLAG")).toBeVisible();
  expect(await textOf(page)).toBe(TEXT.replace("= 0x5", "= 0x12"));
  await page.keyboard.press("Control+z");
  expect(await textOf(page)).toBe(TEXT);
});

test("a wrong value stands at its box, moves nothing and goes with the focus", async ({ page }) => {
  await open(page, TEXT);
  await registerIn(page, "Q0").click();
  const below = box(page, "LEVEL bits");
  const place = await below.boundingBox();
  await box(page, "FLAG bits").fill("7");
  await page.keyboard.press("Enter");
  await expect(box(page, "FLAG bits")).toBeFocused();
  await expect(box(page, "FLAG bits")).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText("Overlaps LEVEL")).toBeVisible();
  expect(await below.boundingBox()).toEqual(place);

  await box(page, "LEVEL reset").focus();
  await expect(box(page, "FLAG bits")).toHaveValue("12");
  expect(await textOf(page)).toBe(TEXT);
});

test("a value of a shared type shows its uses before it changes them", async ({ page }) => {
  await open(page, TEXT);
  await registerIn(page, "Q0").click();
  const bar = registerIn(page, "Q0");
  const place = await bar.boundingBox();
  const before = await barOf(page, "Q0");
  await box(page, "FLAG bits").focus();
  await expect(strip(page)).toContainText("queue_t × 3");
  await box(page, "FLAG bits").fill("15:12");
  await expect(bar).toHaveAccessibleName(/FLAG \[15:12\]/u);
  await expect.poll(() => barOf(page, "Q0")).not.toEqual(before);
  expect(await bar.boundingBox()).toEqual(place);
  await page.keyboard.press("Escape");
  await expect.poll(() => barOf(page, "Q0")).toEqual(before);
  await box(page, "FLAG bits").fill("15:12");
  await page.getByRole("button", { name: "Back to registers" }).click();
  await expect(registerIn(page, "Q2")).toHaveAccessibleName(/FLAG \[15:12\]/u);
  await page.keyboard.press("Control+z");
  await expect(registerIn(page, "Q2")).toHaveAccessibleName(/FLAG \[12\]/u);
  await registerIn(page, "Q0").click();

  // The value of an instance with an assignment of its own belongs to that one.
  await box(page, "LEVEL reset").focus();
  await expect(strip(page)).toContainText("queue_t × 2");
  await page.getByRole("button", { name: "Next register", exact: true }).click();
  await expect(box(page, "Register name")).toHaveValue("Q1");
  await box(page, "LEVEL reset").focus();
  await expect(strip(page)).not.toContainText("queue_t");
  await box(page, "LEVEL reset").fill("0xA");
  await page.keyboard.press("Enter");
  await expect(box(page, "LEVEL reset")).toHaveValue("0xA");
  await box(page, "Register name").fill("SECOND");
  await page.keyboard.press("Enter");
  await expect(box(page, "Address")).toBeFocused();
  await expect(registerIn(page, "SECOND")).toBeVisible();
  expect(await textOf(page)).toBe(
    TEXT.replace("reset = 0x9", "reset = 0xA")
      .replace("queue_t Q1", "queue_t SECOND")
      .replace("Q1.LEVEL", "SECOND.LEVEL"),
  );
});

test("a value from a parameter shows the other values that go before it changes", async ({
  page,
}) => {
  const uses = ["A", "B", "C"].map((name, index) => `  p_reg #(.RST(${index + 5})) ${name};\n`);
  await open(
    page,
    `reg p_reg #(longint RST = 1) { field { sw = rw; hw = r; } F[8] = RST; };\naddrmap top {\n${uses.join("")}};\n`,
  );
  await registerIn(page, "A").click();
  await expect(strip(page)).not.toContainText("p_reg");
  await box(page, "F reset").focus();
  await expect(strip(page)).toContainText("p_reg × 3");
  await expect(strip(page).locator(".item")).toHaveText([/0x6\s*B/u, /0x7\s*C/u]);
  await box(page, "F bits").focus();
  await expect(strip(page).locator(".item")).toHaveCount(0);
});

test("two fields of one type in one register each show the value that goes", async ({ page }) => {
  await open(
    page,
    "field f_t #(longint unsigned V = 1) { sw = rw; hw = r; reset = V; };\n" +
      "addrmap top {\n  reg { f_t A[3:0]; f_t #(.V(2)) B[7:4]; f_t #(.V(3)) C[11:8]; } R;\n};\n",
  );
  await registerIn(page, "R").click();
  await box(page, "A reset").focus();
  await expect(strip(page)).toContainText("0x2R.B");
  await expect(strip(page)).toContainText("0x3R.C");
});

test("a value that the text refuses after the register closed shows its reason below the map", async ({
  page,
}) => {
  await open(page, MACRO_USE);
  await registerIn(page, "R").click();
  await fieldIn(page, "high").fill("top_bit");
  const release = await holdReplies(page);
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Back to registers" }).click();
  await expect(registerIn(page, "R")).toHaveAttribute("aria-expanded", "false");
  await release();
  await expect(strip(page)).toContainText("Used elsewhere");
  await page.keyboard.press("n");
  await expect(box(page, "New register name")).toBeVisible();
});

test("a field comes by key, takes the lowest free bit, and goes from its properties", async ({
  page,
}) => {
  await open(page, TEXT);
  await registerIn(page, "DIV").click();
  await page.keyboard.press("f");
  await expect(fieldIn(page, "FIELD_8")).toBeFocused();
  await page.keyboard.type("GATE");
  await page.keyboard.press("Tab");
  await expect(fieldIn(page, "GATE")).toBeVisible();
  await expect(box(page, "GATE bits")).toHaveValue("8");

  await fieldIn(page, "GATE").focus();
  await page.getByRole("button", { name: "Properties", exact: true }).click();
  const panel = page.getByRole("group", { name: "Field properties" });
  const read = panel.getByRole("combobox", { name: "On read" });
  await read.focus();
  await read.selectOption({ label: "Clear" });
  await expect(read).toHaveValue("rclr");
  await expect(read).toBeFocused();
  await page.getByRole("button", { name: "Declaration" }).click();
  await expect(page.getByLabel("Declaration")).toContainText("onread = rclr;");
  await expect(panel).toBeHidden();
  await page.getByRole("button", { name: "Properties", exact: true }).click();
  await expect(page.getByLabel("Declaration")).toBeHidden();
  await panel.getByRole("button", { name: "Remove field" }).click();
  await expect(fieldIn(page, "GATE")).toHaveCount(0);
  await expect(strip(page)).toContainText("Removed GATE");
  await expect(panel).toHaveCount(0);
  await strip(page).getByRole("button", { name: "Undo" }).click();
  await expect(fieldIn(page, "GATE")).toBeVisible();
});

test("a new register keeps a duplicate name error beside its fields", async ({ page }) => {
  await open(page, TEXT);
  await registerIn(page, "LOAD").focus();
  await page.keyboard.press("n");
  await expect(box(page, "New register name")).toBeFocused();
  await expect(box(page, "New address")).toHaveValue("0x0000_0018");
  await box(page, "New register name").fill("CTRL");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("form", { name: "Add register" }).getByRole("alert")).toContainText(
    "Name in use",
  );
  await expect(box(page, "New register name")).toBeFocused();
  await page.keyboard.type("STATUS");
  await page.keyboard.press("Enter");
  await expect(box(page, "Register name")).toHaveValue("STATUS");
  await page.getByRole("button", { name: "Declaration" }).click();
  await expect(page.getByLabel("Declaration")).toContainText('doc_group = \'{"Timer"}');
  await page.keyboard.press("Control+z");
  await expect(registerIn(page, "STATUS")).toHaveCount(0);
  expect(await textOf(page)).toBe(TEXT);
});

test("several registers move to a folder, and go away, each with one step of undo", async ({
  page,
}) => {
  await open(page, TEXT);
  await registerIn(page, "Q0").focus();
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(strip(page)).toContainText("3 registers");
  await page.keyboard.press("m");
  await expect(page.getByPlaceholder("Group name")).toBeFocused();
  await page.keyboard.type("clo");
  await page.keyboard.press("Enter");
  await expect(strip(page)).toContainText("Move 3 → Clock");
  await expect(page.locator("h2")).toHaveText([/Clock/u, /Timer/u, /Clock/u]);
  await expect(registerIn(page, "Q0")).toBeFocused();
  await page.keyboard.press("Control+z");
  await expect(page.locator("h2")).toHaveText([/top/u, /Timer/u, /Clock/u]);
  expect(await textOf(page)).toBe(TEXT);

  await registerIn(page, "LOAD").focus();
  await page.keyboard.press("Space");
  await registerIn(page, "DIV").click();
  await expect(strip(page)).toContainText("2 registers");
  await page.keyboard.press("Delete");
  await page.keyboard.press("Enter");
  await expect(registerIn(page, "DIV")).toHaveCount(0);
  await expect(registerIn(page, "LOAD")).toHaveCount(0);
  await page.keyboard.press("Control+z");
  await expect(registerIn(page, "DIV")).toBeVisible();
  expect(await textOf(page)).toBe(TEXT);
});

test("an open list of accesses takes the arrow keys, and a closed one gives them to the rows", async ({
  page,
}) => {
  await open(page, TEXT);
  await registerIn(page, "Q0").click();
  const access = page.getByRole("combobox", { name: "FLAG SW" });
  await access.focus();
  await page.keyboard.press("Alt+ArrowDown");
  await expect(access.locator("option", { hasText: /^rw$/u })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(access.locator("option", { hasText: /^r$/u })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(access).toBeFocused();
  await expect(access).toHaveValue("rw");
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("combobox", { name: "LEVEL SW" })).toBeFocused();
});

test("a register that moves to a used address pushes only after a second key", async ({ page }) => {
  await open(page, TEXT);
  await registerIn(page, "LOAD").focus();
  await page.keyboard.press("@");
  await page.keyboard.type("14");
  await expect(strip(page)).toContainText("In use by CTRL");
  await page.keyboard.press("Enter");
  const push = page.getByRole("button", { name: /^Push 1/u });
  await expect(push).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(strip(page)).toContainText("Move 1 → 0x0000_0014 · Push 1");
  const moved = TEXT.replace("CTRL @ 0x14", "CTRL @ 0x18").replace("LOAD @ 0x10", "LOAD @ 0x14");
  expect(await textOf(page)).toBe(moved);
  await page.keyboard.press("Control+z");
  expect(await textOf(page)).toBe(TEXT);

  // The box of the open register asks in the same way.
  await registerIn(page, "LOAD").click();
  await box(page, "Address").fill("0x14");
  await page.keyboard.press("Escape");
  await expect(box(page, "Address")).toHaveValue("0x0000_0010");
  await expect(box(page, "Address")).toBeFocused();
  await box(page, "Address").fill("0x14");
  await page.keyboard.press("Enter");
  await expect(push).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(box(page, "Address")).toHaveValue("0x0000_0010");
  await expect(box(page, "Address")).toBeFocused();
  await box(page, "Address").fill("0x14");
  await page.keyboard.press("Control+.");
  await expect(strip(page)).toContainText("Push 1");
  expect(await textOf(page)).toBe(moved);
});

test("a dragged register goes to the folder below the pointer", async ({ page }) => {
  await open(page, TEXT);
  await registerIn(page, "Q0").dragTo(registerIn(page, "DIV"));
  await expect(strip(page)).toContainText("Move 1 → Clock");
  await expect(registerIn(page, "Q0").and(page.locator(":focus-visible"))).toBeInViewport();
  expect(await textOf(page)).toContain('doc_group = \'{"Clock"}');
  await page.keyboard.press("Control+z");
  expect(await textOf(page)).toBe(TEXT);
});

test("dragging distinguishes a group from the map heading with the same name", async ({ page }) => {
  const assignment = `  Q0->doc_group = '{"top"};\n`;
  const text = TEXT.replace("  Q1.LEVEL", `${assignment}  Q1.LEVEL`);
  await open(page, text);
  const named = page.getByRole("button", { name: "top, 1 register", exact: true });
  const ungrouped = page.getByRole("button", { name: "top, 2 registers", exact: true });

  await registerIn(page, "Q1").dragTo(named);
  await expect(strip(page)).toContainText("Move 1 → top");
  expect(await textOf(page)).toContain(`Q1->doc_group = '{"top"};`);
  await page.keyboard.press("Control+z");
  expect(await textOf(page)).toBe(text);

  await named.dragTo(registerIn(page, "DIV"));
  await expect(strip(page)).toContainText("Merge top → Clock");
  expect(await textOf(page)).toBe(text.replace('{"top"}', '{"Clock"}'));
  await page.keyboard.press("Control+z");
  await expect(named).toBeVisible();

  await registerIn(page, "Q0").dragTo(ungrouped);
  await expect(strip(page)).toContainText("Ungroup 1");
  expect(await textOf(page)).toBe(TEXT);
  await page.keyboard.press("Control+z");
  expect(await textOf(page)).toBe(text);
});

test("Decode reads a value into the fields and leaves the text and the undo steps", async ({
  page,
}) => {
  await open(page, TEXT);
  await registerIn(page, "Q0").click();
  await page.keyboard.press("d");
  const word = box(page, "Hex value");
  await expect(word).toBeFocused();
  await expect(word).toHaveValue("0x00000005");
  await word.fill("32'h0000_10ab");
  await expect(box(page, "LEVEL value")).toHaveValue("0xAB");
  await expect(box(page, "FLAG value")).toHaveValue("0x1");
  await page.keyboard.press("Enter");
  await box(page, "LEVEL value").fill("0xFF");
  await page.keyboard.press("Enter");
  await expect(word).toHaveValue("0x000010FF");
  await page.getByRole("button", { name: "Done" }).click();
  await expect(box(page, "LEVEL reset")).toHaveValue("0x5");
  await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();
  expect(await textOf(page)).toBe(TEXT);
});

test("bits and values keep the numbers of an msb0 register", async ({ page }) => {
  const field = "field { sw = rw; hw = r; }";
  const text = `addrmap top {\n  msb0;\n  reg { ${field} HIGH[0:7] = 0x1; ${field} LOW[24:31] = 0x2; } R @ 0x0;\n};\n`;
  await open(page, text);
  await registerIn(page, "R").click();
  await box(page, "LOW bits").fill("16:23");
  await page.keyboard.press("Enter");
  await expect(box(page, "LOW bits")).toHaveValue("16:23");
  expect(await textOf(page)).toBe(text.replace("24:31", "16:23"));
  await registerIn(page, "R").focus();
  await page.keyboard.press("d");
  await box(page, "Hex value").fill("AB00CD00");
  await expect(box(page, "HIGH value")).toHaveValue("0xAB");
  await expect(box(page, "LOW value")).toHaveValue("0xCD");
});

test("the strip shows the full draft when the register name overflows", async ({ page }) => {
  await open(page, TEXT);
  const long =
    "A_NAME_THAT_IS_MUCH_TOO_LONG_FOR_THE_ROW_OF_ITS_REGISTER_EVEN_WHEN_THE_ADDRESS_WRAPS";
  await registerIn(page, "DIV").click();
  const name = box(page, "Register name");
  await name.fill(long);
  expect(await name.evaluate((input) => input.scrollWidth > input.clientWidth)).toBe(true);
  await expect(strip(page)).toContainText(long);
  await expect(strip(page)).not.toContainText("DIV");
});

test("an unusual field has a line in the source and a fact in the strip, but no sign", async ({
  page,
}) => {
  const field = "field { sw = rw; hw = r; }";
  await open(
    page,
    `addrmap top {\n  reg { accesswidth = 8; ${field} WIDE[11:4] = 0x0; } R @ 0x0;\n  reg { ${field} A; } S @ 0x4;\n};\n`,
  );
  await registerIn(page, "R").click();
  await expect(strip(page)).toContainText("WIDE crosses accesswidth");
  await expect(page.getByText("≠")).toHaveCount(0);
  await page.keyboard.press("Control+e");
  await expect(editor(page).locator(".hint-place")).toHaveText("WIDE[11:4] = 0x0");
});

test("a chosen theme outlasts a reload", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await open(page, TEXT);
  const menu = page.getByRole("button", { name: "chip.rdl" });
  await menu.click();
  await page.getByRole("menuitem", { name: "Dark" }).click();
  await start(page);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await open(page, TEXT);
  await menu.click();
  await page.getByRole("menuitem", { name: "Light" }).click();
  await start(page);
  await expect(page.locator("html")).not.toHaveAttribute("data-theme");
});

test("a page without storage for the theme opens a file", async ({ page }) => {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  await page.addInitScript(() => {
    Object.defineProperty(globalThis, "localStorage", {
      get: (): unknown => new DOMException("", "Nope").code.toFixed(-1),
    });
  });
  await open(page, TEXT);
  expect(problems).toEqual([]);
});

test("the focus stays with a field that its new bits move to another row", async ({ page }) => {
  await open(page, TEXT);
  await registerIn(page, "Q0").click();
  await expect(page.locator("[data-row] [data-key=field]").first()).toHaveValue("FLAG");
  await box(page, "LEVEL bits").fill("27:20");
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("[data-row] [data-key=field]").first()).toHaveValue("LEVEL");
  await expect(box(page, "LEVEL name")).toBeFocused();
});

async function editGroup(page: Page) {
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit group" }).click();
  await expect(box(page, "Group")).toBeFocused();
  return box(page, "Group");
}

test("Edit group can add and clear a group with the map's name", async ({ page }) => {
  const text = `${FIELD_TYPE}
addrmap top {
  f_t FIRST @ 0x0;
  f_t LAST @ 0x4;
};`;
  await open(page, text);
  await registerIn(page, "FIRST").click();
  const group = await editGroup(page);
  await expect(group).toHaveValue("");
  await group.press("Enter");
  await expect(box(page, "Register name")).toBeFocused();
  await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();
  expect(await textOf(page)).toBe(text);

  await editGroup(page);
  await group.fill("top");
  await group.press("Enter");
  await page.getByRole("button", { name: "Back to registers" }).click();
  await expect(page.getByRole("button", { name: "top, 1 register", exact: true })).toHaveCount(2);
  const grouped = await textOf(page);
  expect(grouped).toContain(`FIRST->doc_group = '{"top"};`);
  expect(grouped).toContain("f_t FIRST @ 0x0;\n  f_t LAST @ 0x4;");

  await registerIn(page, "FIRST").click();
  await editGroup(page);
  await expect(group).toHaveValue("top");
  await group.fill("");
  await group.press("Enter");
  await page.getByRole("button", { name: "Back to registers" }).click();
  await expect(page.getByRole("button", { name: "top, 2 registers", exact: true })).toBeVisible();
  expect(await textOf(page)).not.toContain("->doc_group");
  await page.keyboard.press("Control+z");
  expect(await textOf(page)).toBe(grouped);
  await page.keyboard.press("Control+z");
  expect(await textOf(page)).toBe(text);
});

test("Ungroup is unavailable for a group inherited from a named type", async ({ page }) => {
  const text = TEXT.replace("reg queue_t {", `reg queue_t { doc_group = '{"Queue"};`).replace(
    "Q1.LEVEL->reset",
    `Q1->doc_group = '{"Override"};\n  Q1.LEVEL->reset`,
  );
  await open(page, text);
  await registerIn(page, "Q0").press("m");
  await expect(box(page, "Group name")).toBeFocused();
  const ungroup = page.getByRole("button", { name: "Ungroup" });
  await expect(ungroup).toHaveCount(0);
  await page.keyboard.press("Escape");
  await registerIn(page, "Q1").press("m");
  await ungroup.click();
  await expect(strip(page)).toContainText("Set elsewhere");
  expect(await textOf(page)).toBe(text);
});

test("Ungroup is unavailable for an inline register with a default group", async ({ page }) => {
  await open(
    page,
    `property doc_group { type = string[]; component = reg; };
addrmap top {
  default doc_group = '{"All"};
  reg { field {} A; } R;
};`,
  );
  await registerIn(page, "R").press("m");
  await expect(box(page, "Group name")).toBeFocused();
  await expect(page.getByRole("button", { name: "Ungroup" })).toHaveCount(0);
});

test("a folder gets another path in the heading, and the register goes there", async ({ page }) => {
  await open(page, TEXT);
  await registerIn(page, "DIV").click();
  await editGroup(page);
  await box(page, "Group").fill("Clock / PLL");
  await page.keyboard.press("Enter");
  await expect(box(page, "Register name")).toBeFocused();
  await expect(page.getByText("Clock / PLL", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Back to registers" }).click();
  await expect(page.getByRole("heading", { name: "Clock / PLL", exact: true })).toBeVisible();
  expect(await textOf(page)).toBe(TEXT.replace('{"Clock"}', '{"Clock", "PLL"}'));
});

test("a folder that the text cannot have comes back into its box with the reason", async ({
  page,
}) => {
  await open(page, TEXT.replace("addrmap top {", `addrmap top {\n  default doc_group = '{"All"};`));
  await registerIn(page, "DIV").click();
  await editGroup(page);
  await box(page, "Group").fill("");
  await page.keyboard.press("Enter");
  await expect(box(page, "Group")).toBeFocused();
  await expect(box(page, "Group")).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("alert").filter({ hasText: "Set elsewhere" })).toBeVisible();
});

test("a refused value comes back into its box while the next one has the focus", async ({
  page,
}) => {
  await open(page, MACRO_USE);
  await registerIn(page, "R").click();
  await fieldIn(page, "high").fill("top_bit");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert").filter({ hasText: "Used elsewhere" })).toBeVisible();
  const refused = page.locator("[data-key=field]").first();
  await expect(refused).toBeFocused();
  await expect(refused).toHaveValue("top_bit");
});

test("the menu of an enum writes the reset, and the decoded value with Decode", async ({
  page,
}) => {
  const text = `enum speed_e { slow = 0; fast = 3; };
addrmap top {
  reg { field { sw = rw; hw = r; encode = speed_e; } SPEED[1:0] = 0x0; } R @ 0x0;
};
`;
  await open(page, text);
  await registerIn(page, "R").click();
  await page.getByRole("button", { name: "SPEED reset enum speed_e" }).click();
  await page.getByRole("menuitem", { name: /speed_e::fast/u }).click();
  await expect(box(page, "SPEED reset")).toBeFocused();
  await expect(box(page, "SPEED reset")).toHaveValue("0x3");
  expect(await textOf(page)).toBe(text.replace("= 0x0; }", "= bit'(speed_e::fast); }"));
  await registerIn(page, "R").focus();
  await page.keyboard.press("d");
  await page.getByRole("button", { name: "SPEED value enum fast" }).click();
  await page.getByRole("menuitem", { name: "slow" }).click();
  await expect(box(page, "Hex value")).toHaveValue("0x00000000");
  await expect(box(page, "SPEED value")).toBeFocused();
  expect(await textOf(page)).toContain("= bit'(speed_e::fast);");
});

test("an address of a register that another compiler puts elsewhere changes in the text", async ({
  page,
}) => {
  const register = "reg { field { sw = rw; hw = r; } a[8]; }";
  const text = `addrmap top {
  regfile { ${register} A; regfile { ${register} X; } inner[2] += 0x10; ${register} B; } F;
  regfile { ${register} C @ 0x0; ${register} D @ 0xC; } G;
};
`;
  await open(page, text);
  await expect(registerIn(page, "C")).toContainText("≠");
  await registerIn(page, "C").click();
  const address = Number((await box(page, "Address").inputValue()).replace("_", ""));
  await box(page, "Address").fill(`0x${(address + 4).toString(16)}`);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Undo" })).toBeEnabled();
  expect(await textOf(page)).toBe(text.replace("C @ 0x0", "C @ 0x4"));
});

test("a message goes with the next key, and Escape takes only the message", async ({ page }) => {
  await open(page, TEXT);
  await registerIn(page, "DIV").click();
  await page.getByRole("button", { name: "Properties", exact: true }).click();
  const remove = page.getByRole("button", { name: "Remove field" });
  await remove.click();
  await expect(strip(page)).toContainText("Last field · DIV");
  await page.keyboard.press("Escape");
  await expect(strip(page)).not.toContainText("Last field");
  await expect(remove).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(remove).toBeHidden();
  await expect(box(page, "Address")).toBeVisible();
});

for (const action of ["opening", "closing"]) {
  test(`${action} Declaration commits the current field before the next edit`, async ({ page }) => {
    const text = chip(1);
    await open(page, text);
    await registerIn(page, "DMA0_CTRL").click();
    const declaration = page.getByRole("button", { name: "Declaration" });
    if (action === "closing") await declaration.click();

    await fieldIn(page, "mode").fill("speed");
    await declaration.click();
    await expect(declaration).toHaveAttribute("aria-expanded", String(action === "opening"));
    await fieldIn(page, "start").fill("run");
    await page.keyboard.press("Enter");
    const renamed = text.replace("mode[", "speed[");
    await expect.poll(() => textOf(page)).toBe(renamed.replace("start[", "run["));
    await page.keyboard.press("Control+z");
    await expect.poll(() => textOf(page)).toBe(renamed);
  });
}

test("an invalid field keeps focus and prevents changing panes", async ({ page }) => {
  await open(page, chip(1));
  await registerIn(page, "DMA0_CTRL").click();
  const mode = fieldIn(page, "mode");
  await mode.fill("9bad");
  for (const name of ["Declaration", "Properties"]) {
    await page.getByRole("button", { name, exact: true }).click();
    await expect(mode).toBeFocused();
    await expect(mode).toHaveValue("9bad");
    await expect(mode).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByLabel("Declaration")).toBeHidden();
    await expect(page.getByRole("group", { name: "Field properties" })).toBeHidden();
  }
});

test("Declaration keeps earlier pending edits through Escape and Undo", async ({ page }) => {
  const text = `addrmap top {
  reg {
    field { sw = rw; hw = r; } LEVEL[7:0] = 0x5;
    field { sw = rw; hw = r; } FLAG[12:12] = 0x0;
  } Q0 @ 0x0;
};
`;
  await open(page, text);
  await registerIn(page, "Q0").click();
  const release = await holdReplies(page);
  await box(page, "FLAG bits").fill("15:12");
  await page.keyboard.press("Enter");
  await expect(box(page, "FLAG bits")).toHaveValue("15:12");
  await page.getByRole("button", { name: "Declaration" }).click();
  const declaration = page.getByLabel("Declaration");
  await expect(declaration).toBeVisible();
  await expect(declaration).toContainText("FLAG[15:12]");
  const reset = box(page, "LEVEL reset");
  await reset.fill("18");
  await expect(declaration).toContainText("LEVEL[7:0] = 0x12;");
  await page.keyboard.press("Escape");
  await expect(reset).toHaveValue("0x5");
  await expect(declaration).toContainText("LEVEL[7:0] = 0x5;");
  await expect(declaration).toContainText("FLAG[15:12]");
  const address = box(page, "Address");
  await address.fill("0x20");
  await page.keyboard.press("Enter");
  await expect(address).toHaveValue("0x0000_0020");
  await expect(declaration).toContainText("Q0 @ 0x20;");
  await page.keyboard.press("Control+z");
  await expect(address).toHaveValue("0x0000_0000");
  await expect(declaration).toContainText("Q0 @ 0x0;");
  await expect(declaration).toContainText("FLAG[15:12]");
  await page.keyboard.press("Control+z");
  await expect(box(page, "FLAG bits")).toHaveValue("12");
  await expect(declaration).toContainText("FLAG[12:12]");
  await release();
  await box(page, "LEVEL reset").fill("9");
  await page.keyboard.press("Enter");
  await expect.poll(() => textOf(page)).toBe(text.replace("= 0x5", "= 0x9"));
});

test("the commands also work with the source beside the map", async ({ page }) => {
  await open(page, TEXT);
  await page.keyboard.press("Control+e");
  await registerIn(page, "DIV").click();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Move to address/u }).click();
  await strip(page).getByRole("textbox").fill("24");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Move", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(editor(page)).toContainText("DIV @ 0x24;");
  await registerIn(page, "Q0").focus();
  await page.keyboard.press("m");
  await page.getByRole("button", { name: /^Clock/u }).click();
  await expect(strip(page)).toContainText("Move 1 → Clock");
  await expect(editor(page)).toContainText(`doc_group = '{"Clock"}`);
});

test("on a short phone, Decode is in reach before and after scrolling to the last field", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 460 });
  const fields = Array.from({ length: 16 }, (_, bit) => `field {} F${bit}[${bit}:${bit}];`);
  await open(page, `addrmap top { reg { ${fields.join(" ")} } Q0; };`);
  await registerIn(page, "Q0").click();
  const decode = page.getByRole("button", { name: "Decode", exact: true });
  const last = fieldIn(page, "F0");
  await expect(decode).toBeInViewport({ ratio: 1 });
  await expect(last).not.toBeInViewport();
  await decode.hover();
  await page.mouse.wheel(0, 1200);
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(decode).not.toBeInViewport();
  await page.mouse.wheel(0, -1200);
  await expect(decode).toBeInViewport({ ratio: 1 });
  await decode.click();
  await expect(box(page, "Hex value")).toBeFocused();
  await expect(box(page, "Hex value")).toBeInViewport({ ratio: 1 });
});

test("on a phone, value errors stay on screen and the strip shows the other notation", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const more = Array.from(
    { length: 30 },
    (_, index) => `  queue_t R${index} @ 0x${(0x100 + index * 4).toString(16)};\n`,
  );
  await open(page, TEXT.replace(/\};\n$/u, `${more.join("")}};\n`));
  const overview = page.locator(".rail");
  await expect(overview).toBeVisible();
  await registerIn(page, "Q0").click();
  await expect(overview).toHaveCount(0);
  for (const [typed, wrong] of [
    ["256", "Max 0xFF"],
    ["zz", "Decimal or 0x hex"],
  ] as const) {
    await box(page, "LEVEL reset").fill(typed);
    const label = page.getByRole("alert").getByText(wrong, { exact: true });
    await expect(label).toBeInViewport({ ratio: 1 });
    const bounds = await label.boundingBox();
    if (!bounds) throw new Error("Missing error label");
    expect(bounds.x).toBeGreaterThanOrEqual(8);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(390 - 8);
  }
  await box(page, "LEVEL reset").fill("0x00000000F0");
  await expect(strip(page)).toContainText("240 dec");
  await page.keyboard.press("Escape");
  await expect(strip(page)).not.toContainText("dec");
  await registerIn(page, "Q0").focus();
  await page.keyboard.press("m");
  const group = box(page, "Group name");
  await expect(group).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(group).not.toBeFocused();
  await expect(page.locator(".find kbd")).toBeHidden();
});

test("a long touch chooses a register", async ({ browser, baseURL }) => {
  const context = await browser.newContext({
    baseURL,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
  });
  const page = await context.newPage();
  await open(page, TEXT);
  await hold(page, "LOAD");
  await expect(strip(page)).toContainText("LOAD");
  await registerIn(page, "CTRL").tap();
  await expect(strip(page)).toContainText("2 registers");
  await context.close();
});
