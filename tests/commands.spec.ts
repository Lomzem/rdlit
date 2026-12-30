import { expect, type Page } from "@playwright/test";
import {
  box,
  chip,
  holdReplies,
  open,
  registerIn,
  strip,
  test,
  textOf,
  untilStored,
} from "./chip.ts";

const FIELD = "field { sw = rw; hw = r; }";
const TEXT = `property doc_group { type = string[]; component = reg; };
reg queue_t { ${FIELD} LEVEL[8] = 0x5; ${FIELD} FLAG = 0x0; };
addrmap top {
  queue_t Q0 @ 0x0;
  queue_t Q1 @ 0x4;
  Q1.LEVEL->reset = 0x9;
  Q1.FLAG->reset = 0x1;
  queue_t P0 @ 0x8, P1 @ 0xC;
  reg { doc_group = '{"Timer"}; ${FIELD} run = 0x0; } LOAD @ 0x10;
  regfile { reg { ${FIELD} mode[4] = 0x4; } IN @ 0x0; } ONE @ 0x100;
};
`;
const OLDER = TEXT.replace("run = 0x0", "run = 0x1");

test("Collapse all from an open register focuses Expand all", async ({ page }) => {
  await open(page, chip(4));
  await registerIn(page, "DMA0_CTRL").press("Enter");
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Commands" }).fill("Collapse all");
  await page.keyboard.press("Enter");
  const expand = page.getByRole("button", { name: "Expand all" });
  await expect(expand).toBeFocused();
  await expect(expand).toBeInViewport({ ratio: 1 });
});

test("Group registers reveals and focuses the register reached in detail", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 568 });
  await open(page, chip(16));
  const register = registerIn(page, "DMA0_LIMIT");
  await expect(register).not.toBeInViewport();
  await registerIn(page, "DMA0_CTRL").press("Enter");
  for (let step = 0; step < 7; step += 1) await page.keyboard.press("Alt+Shift+ArrowDown");
  await expect(box(page, "Register name")).toHaveValue("DMA0_LIMIT");
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "Commands" }).fill("Group registers");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Select DMA0_LIMIT" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(register).toBeFocused();
  await expect(register).toBeInViewport({ ratio: 1 });
});

async function holdAfterFirstEdit(page: Page) {
  await open(page, TEXT);
  await registerIn(page, "LOAD").click();
  await box(page, "run reset").fill("1");
  await page.keyboard.press("Enter");
  await expect.poll(() => textOf(page)).toBe(OLDER);
  await registerIn(page, "LOAD").focus();
  await page.keyboard.press("Escape");
  await untilStored(page);
  return holdReplies(page);
}

const WAYS: Readonly<Record<string, (page: Page) => Promise<void>>> = {
  undo: (page) => page.keyboard.press("Control+z"),
  Escape: (page) => page.keyboard.press("Escape"),
  Cancel: (page) => page.getByRole("button", { name: "Cancel" }).click(),
};

for (const [name, takeBack] of Object.entries(WAYS)) {
  test(`${name} takes back a deletion that waits, and no older step`, async ({ page }) => {
    const release = await holdAfterFirstEdit(page);
    await registerIn(page, "Q0").focus();
    await page.keyboard.press("Delete");
    await page.keyboard.press("Enter");
    await takeBack(page);
    await expect(strip(page)).not.toContainText("Delete");
    await expect(registerIn(page, "Q0")).toBeFocused();
    await release();
    expect(await textOf(page)).toBe(OLDER);
    await page.keyboard.press("Control+z");
    expect(await textOf(page)).toBe(TEXT);
  });
}

test("the browser asks before a page with an edit that waits goes away", async ({ page }) => {
  const release = await holdAfterFirstEdit(page);
  await registerIn(page, "Q0").click();
  await box(page, "LEVEL reset").fill("7");
  await page.keyboard.press("Enter");
  const asked = page.waitForEvent("dialog");
  void page.evaluate(() => location.reload());
  const dialog = await asked;
  expect(dialog.type()).toBe("beforeunload");
  await dialog.dismiss();
  await release();
  await expect.poll(() => textOf(page)).toBe(OLDER.replace("= 0x5", "= 0x7"));
});

test("the browser asks before a page with a typed value goes away", async ({ page }) => {
  await open(page, TEXT);
  await registerIn(page, "LOAD").click();
  await box(page, "run reset").fill("1");
  const asked = page.waitForEvent("dialog");
  void page.evaluate(() => location.reload());
  const dialog = await asked;
  expect(dialog.type()).toBe("beforeunload");
  await dialog.dismiss();
  await page.keyboard.press("Escape");
  await page.reload();
  await expect(registerIn(page, "LOAD")).toBeVisible();
});

test("while the strip asks, the letters and arrows do nothing to the map", async ({ page }) => {
  await open(page, TEXT);
  await registerIn(page, "Q0").focus();
  await page.keyboard.press("Delete");
  const remove = page.getByRole("button", { name: "Delete", exact: true });
  await expect(remove).toBeFocused();
  for (const key of ["n", "m", "@", "ArrowDown", "Shift+ArrowDown", "/"]) {
    await page.keyboard.press(key);
    await expect(remove).toBeFocused();
    await expect(strip(page)).toContainText(/Delete 1 register\s*·\s*Q0/u);
  }
});

test("a deletion names what goes with the registers before it runs", async ({ page }) => {
  await open(page, TEXT);
  await registerIn(page, "Q1").focus();
  await page.keyboard.press("Delete");
  await expect(strip(page)).toContainText(/Delete 1 register\s*·\s*Q1\s*·\s*2 assignments/u);
  await page.keyboard.press("Enter");
  await expect(registerIn(page, "Q1")).toHaveCount(0);
  const [q1, ...rest] = [
    "  queue_t Q1 @ 0x4;\n",
    "  Q1.LEVEL->reset = 0x9;\n",
    "  Q1.FLAG->reset = 0x1;\n",
  ];
  const without = rest.reduce((text, line) => text.replace(line, ""), TEXT.replace(q1 ?? "", ""));
  expect(await textOf(page)).toBe(without);

  await registerIn(page, "P0").focus();
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("Delete");
  await page.keyboard.press("Enter");
  await expect(registerIn(page, "P1")).toHaveCount(0);
  const single = without.replace("  queue_t P0 @ 0x8, P1 @ 0xC;\n", "");
  expect(await textOf(page)).toBe(single);

  await registerIn(page, "IN").focus();
  await page.keyboard.press("Delete");
  await expect(strip(page)).toContainText(/Delete 1 register\s*·\s*IN\s*·\s*regfile ONE/u);
  await page.keyboard.press("Enter");
  await expect(registerIn(page, "IN")).toHaveCount(0);
  expect(await textOf(page)).not.toContain("regfile");
});

test("a deletion tells two files of registers with one name apart", async ({ page }) => {
  const reg = "reg { field {} F; }";
  await open(
    page,
    `addrmap top { regfile { ${reg} A; regfile { ${reg} X; } inner; } one @ 0x0; regfile { ${reg} B; regfile { ${reg} Y; } inner; } two @ 0x10; };`,
  );
  await registerIn(page, "X").click({ modifiers: ["Control"] });
  await registerIn(page, "Y").click({ modifiers: ["Control"] });
  await page.keyboard.press("Delete");
  await expect(strip(page)).toContainText("regfile one.inner");
  await expect(strip(page)).toContainText("regfile two.inner");
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(registerIn(page, "X")).toHaveCount(0);
  await expect(registerIn(page, "A")).toBeVisible();
});

test("a register that comes in an open element of an array has its address in the element", async ({
  page,
}) => {
  const register = `reg { ${FIELD} A; } CTRL @ 0x0;`;
  await open(page, `addrmap top {\n  regfile { ${register} } CH[4] @ 0x100 += 0x20;\n};\n`);
  await page.getByRole("button", { name: "CH [1]" }).click();
  await registerIn(page, "CTRL").focus();
  await page.keyboard.press("n");
  await expect(box(page, "New address")).toHaveValue("0x0000_0124");
  await page.keyboard.type("DATA");
  await page.keyboard.press("Enter");
  await expect(box(page, "New address")).toHaveCount(0);
  await expect(box(page, "Register name")).toHaveValue("DATA");
  expect(await textOf(page)).toMatch(/\} DATA @ 0x4;/u);
});

test("a new register in an open element knows the addresses of that element", async ({ page }) => {
  const ports = `reg { ${FIELD} A; } CFG @ 0x0;\n    reg { ${FIELD} A; } STAT @ 0x4;`;
  await open(page, `addrmap top {\n  regfile {\n    ${ports}\n  } PORT[4] @ 0x100 += 0x20;\n};\n`);
  await page.getByRole("button", { name: "PORT [1]" }).click();
  await registerIn(page, "CFG").focus();
  await page.keyboard.press("n");
  const wrong = page.getByRole("form", { name: "Add register" }).getByRole("alert");
  await box(page, "New address").fill("120");
  await page.keyboard.press("Enter");
  await expect(wrong).toHaveText("In use by CFG");
  await box(page, "New address").fill("108");
  await page.keyboard.press("Enter");
  await expect(wrong).toHaveText("Next 0x0000_0128");
  await box(page, "New address").fill("130");
  await page.keyboard.press("Enter");
  await expect(box(page, "New address")).toHaveCount(0);
  expect(await textOf(page)).toMatch(/\} REG_2 @ 0x10;/u);
});

test("the last register of a file stays", async ({ page }) => {
  await open(page, `addrmap top { reg { ${FIELD} A; } ONLY @ 0x0; };`);
  await registerIn(page, "ONLY").focus();
  await page.keyboard.press("Delete");
  await expect(strip(page)).toContainText("Last register");
  await expect(page.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);
});

test("a typed name makes a new folder, and the list keeps the ones that match", async ({
  page,
}) => {
  await open(page, TEXT);
  await registerIn(page, "Q0").focus();
  await page.keyboard.press("m");
  await page.keyboard.type("Tim");
  await expect(page.getByRole("button", { name: /^Timer/u })).toBeVisible();
  await page.getByRole("button", { name: "New group Tim" }).click();
  await expect(strip(page)).toContainText("Move 1 → Tim");
  await page.keyboard.press("Control+z");
  expect(await textOf(page)).toBe(TEXT);
  await registerIn(page, "Q0").focus();
  await page.keyboard.press("m");
  await page.keyboard.type("Clock/PLL");
  await page.keyboard.press("Enter");
  await expect(strip(page)).toContainText("Move 1 → Clock / PLL");
  expect(await textOf(page)).toContain('Q0->doc_group = \'{"Clock", "PLL"};');
});

test("Enter in the search for a folder takes the one with the mark", async ({ page }) => {
  await open(page, TEXT);
  const marked = page.locator("[data-destination][aria-current=true]");
  const move = async (typed: string) => {
    await registerIn(page, "Q0").focus();
    await page.keyboard.press("m");
    await expect(page.locator("[data-destination]").first()).toBeVisible();
    await expect(marked).toHaveCount(0);
    await page.keyboard.type(typed);
  };
  await move("Tim");
  await expect(marked).toHaveText(/^Timer/u);
  await page.keyboard.press("Enter");
  await expect(strip(page)).toContainText("Move 1 → Timer");
  await page.keyboard.press("Control+z");

  await move("Tim");
  await expect(marked).toHaveText(/^Timer/u);
  await page.keyboard.press("ArrowUp");
  await expect(page.getByRole("button", { name: "New group Tim" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(strip(page)).toContainText(/Move 1 → Tim\s/u);
});

test("a slash means the same in both boxes for a folder", async ({ page }) => {
  await open(page, TEXT);
  await registerIn(page, "Q0").focus();
  await page.keyboard.press("m");
  await page.keyboard.type("Bus / I/O");
  await page.keyboard.press("Enter");
  await expect(strip(page)).toContainText("Move 1 → Bus / I/O");
  const moved = await textOf(page);
  expect(moved).toContain('\'{"Bus", "I/O"}');
  await page.keyboard.press("Control+z");
  await registerIn(page, "Q0").click();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Edit group" }).click();
  await box(page, "Group").fill("Bus / I/O");
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Back to registers" }).click();
  await expect(page.locator("h2").first()).toContainText("Bus");
  expect(await textOf(page)).toBe(moved);
});

test("only a block of a bar shows its name at the pointer", async ({ page }) => {
  await open(page, TEXT);
  await registerIn(page, "Q0").focus();
  const label = page.locator(".pointed");
  await registerIn(page, "Q1").locator("[data-field]").first().hover();
  await expect(label).toContainText("FLAG [8] rw");
  await page.keyboard.press("Enter");
  await expect(box(page, "LEVEL reset")).toBeVisible();
  await expect(label).toHaveCount(0);
  for (const name of ["LEVEL reset", "FLAG bits", "Address"]) {
    await box(page, name).hover();
    await expect(label).toHaveCount(0);
  }
});

function registerAt(name: string, address: string) {
  return `  reg { ${FIELD} A; } ${name} @ ${address};\n`;
}

test("the button to push says how far the registers really move", async ({ page }) => {
  const near = `${registerAt("A0", "0x0")}${registerAt("A1", "0x10")}${registerAt("A2", "0x14")}${registerAt("A3", "0x18")}`;
  await open(page, `addrmap top {\n${near}};\n`);
  await registerIn(page, "A1").focus();
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("@");
  await page.keyboard.type("0");
  await expect(page.getByRole("button", { name: /^Push/u })).toHaveText("Push 1\u3000+0x8");
});

test("a deletion started before its answer deletes only when no assignments go with it", async ({
  page,
}) => {
  await open(page, TEXT);
  const releaseFirst = await holdReplies(page);
  await registerIn(page, "Q0").focus();
  await page.keyboard.press("Delete");
  await page.keyboard.press("Enter");
  await expect(registerIn(page, "Q0")).toBeVisible();
  await releaseFirst();
  await expect(registerIn(page, "Q0")).toHaveCount(0);

  const releaseSecond = await holdReplies(page);
  await registerIn(page, "Q1").focus();
  await page.keyboard.press("Delete");
  await page.keyboard.press("Enter");
  await releaseSecond();
  await expect(strip(page)).toContainText(/Delete 1 register\s*·\s*Q1\s*·\s*2 assignments/u);
  await expect(registerIn(page, "Q1")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(registerIn(page, "Q1")).toHaveCount(0);
  expect(await textOf(page)).not.toContain("Q1.LEVEL->reset");
});
