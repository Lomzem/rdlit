import { expect, type Page } from "@playwright/test";
import { box, chip, editor, open, registerIn, strip, test, textOf } from "./chip.ts";

const REG = "reg { field { sw = rw; } data[8] = 0; }";
const FLAT = `addrmap top {
  ${REG} FIRST @ 0x0;
  ${REG} MIDDLE @ 0x4;
  ${REG} LAST @ 0x8;
};`;
const GROUPS = `property doc_group { type = string[]; component = reg; };
addrmap top {
  ${REG} FIRST @ 0x0;
  ${REG} MIDDLE @ 0x4;
  ${REG} LAST @ 0x8;
  FIRST->doc_group = '{"Port"};
  MIDDLE->doc_group = '{"Bus"};
  LAST->doc_group = '{"Port"};
};`;

function button(page: Page, name: string) {
  return page.getByRole("button", { name, exact: true });
}

test("Group registers creates a group on a flat map and Ungroup removes it in one edit", async ({
  page,
}) => {
  await open(page, FLAT);
  await button(page, "Group registers").click();
  await button(page, "Select all").click();
  await expect(strip(page)).toContainText("3 registers");
  await button(page, "Group…").click();
  await expect(box(page, "Group name")).toBeFocused();
  await page.keyboard.type("Channel");
  await button(page, "New group Channel").click();
  await expect(button(page, "Channel, 3 registers")).toBeVisible();
  await expect(registerIn(page, "FIRST")).toBeFocused();
  const grouped = await textOf(page);
  expect(grouped.match(/doc_group = '\{"Channel"\}/gu)).toHaveLength(3);
  expect(grouped.match(/\} \w+ @ 0x\d;/gu)).toEqual([
    "} FIRST @ 0x0;",
    "} MIDDLE @ 0x4;",
    "} LAST @ 0x8;",
  ]);
  await registerIn(page, "FIRST").press("Shift+ArrowDown");
  await page.keyboard.press("Shift+ArrowDown");
  await page.keyboard.press("m");
  await button(page, "Ungroup").click();
  await expect(button(page, "top, 3 registers")).toBeVisible();
  expect(await textOf(page)).not.toContain("doc_group =");
  await page.keyboard.press("Control+z");
  await expect(button(page, "Channel, 3 registers")).toBeVisible();
  expect(await textOf(page)).toBe(grouped);
});

test("repeated sections fold independently and a search opens only the matching section", async ({
  page,
}) => {
  await open(page, GROUPS);
  const ports = button(page, "Port, 1 register");
  await ports.first().press("Enter");
  await expect(ports.first()).toBeFocused();
  await expect(ports.first()).toHaveAttribute("aria-expanded", "false");
  await expect(registerIn(page, "FIRST")).toHaveCount(0);
  await expect(registerIn(page, "LAST")).toBeVisible();
  await button(page, "Bus, 1 register").click();
  await page.keyboard.press("/");
  await page.keyboard.type("FIRST");
  await expect(registerIn(page, "FIRST")).toHaveAttribute("aria-current", "true");
  await page.keyboard.press("Enter");
  await expect(box(page, "Register name")).toHaveValue("FIRST");
  await expect(ports).toHaveCount(0);
  await button(page, "Back to registers").click();
  await expect(registerIn(page, "FIRST")).toBeFocused();
  await expect(ports.first()).toHaveAttribute("aria-expanded", "true");
  await expect(button(page, "Bus, 1 register")).toHaveAttribute("aria-expanded", "false");
  await expect(registerIn(page, "MIDDLE")).toHaveCount(0);
  await expect(registerIn(page, "LAST")).toBeVisible();
  await button(page, "Expand all").click();
  await expect(registerIn(page, "MIDDLE")).toBeVisible();
  await expect(page.locator("[data-register-editor]")).toHaveCount(0);
});

for (const action of ["Edit group", "Full source"]) {
  test(`${action} keeps the open register navigable when it joins a folded group`, async ({
    page,
  }) => {
    await open(page, GROUPS);
    await button(page, "Bus, 1 register").click();
    await expect(registerIn(page, "MIDDLE")).toBeHidden();
    const first = registerIn(page, "FIRST");
    await first.press("Enter");
    if (action === "Edit group") {
      await button(page, "More").click();
      await page.getByRole("menuitem", { name: "Edit group" }).click();
      await box(page, "Group").fill("Bus");
      await page.keyboard.press("Enter");
    } else {
      await page.keyboard.press("Control+e");
      await editor(page).getByText("FIRST->doc_group").click();
      await page.keyboard.press("Home");
      await page.keyboard.press("Shift+End");
      await page.keyboard.insertText(`FIRST->doc_group = '{"Bus"};`);
    }
    await expect(page.getByTitle("Bus", { exact: true })).toBeVisible();
    await expect(box(page, "Register name")).toHaveValue("FIRST");
    await expect(button(page, "Next register")).toBeEnabled();
    await first.press("p");
    await expect(box(page, "Description")).toBeFocused();
    await button(page, "Next register").click();
    await expect(box(page, "Register name")).toHaveValue("MIDDLE");
  });
}

test("Back commits a rename and folding the map preserves it without reopening the register", async ({
  page,
}) => {
  await open(page, FLAT);
  await registerIn(page, "FIRST").click();
  await box(page, "Register name").fill("UPDATED");
  await button(page, "Back to registers").click();
  await expect(registerIn(page, "UPDATED")).toBeFocused();
  await expect(registerIn(page, "FIRST")).toHaveCount(0);
  await button(page, "Collapse all").click();
  await expect(button(page, "Expand all")).toBeFocused();
  await expect(registerIn(page, "UPDATED")).toHaveCount(0);
  await expect(button(page, "top, 3 registers")).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Enter");
  await expect(registerIn(page, "UPDATED")).toBeVisible();
  await expect(page.locator("[data-register-editor]")).toHaveCount(0);
  expect(await textOf(page)).toContain("UPDATED @ 0x0");
});

test("after Collapse all, move and delete require an explicit selection", async ({ page }) => {
  await open(page, FLAT);
  const first = registerIn(page, "FIRST");
  await first.press("Enter");
  await expect(box(page, "Register name")).toHaveValue("FIRST");
  await button(page, "Back to registers").click();
  await expect(first).toBeFocused();
  await button(page, "Collapse all").click();
  await expect(first).toBeHidden();
  const expand = button(page, "Expand all");
  await expect(expand).toBeFocused();
  for (const key of ["Delete", "m", "@"]) {
    await page.keyboard.press(key);
    await expect(page.getByRole("group", { name: "Command", exact: true })).toHaveCount(0);
    await expect(expand).toBeFocused();
  }
  await page.keyboard.press("Enter");
  await first.press("Shift+ArrowDown");
  await expect(strip(page)).toContainText("2 registers");
  await button(page, "Collapse all").click();
  await expect(expand).toBeFocused();
  await page.keyboard.press("Delete");
  await expect(strip(page)).toContainText("Delete 2 registers");
});

test("Back keeps an invalid rename visible and focused in the register", async ({ page }) => {
  await open(page, FLAT);
  await registerIn(page, "FIRST").click();
  const name = box(page, "Register name");
  await name.fill("9BAD");
  await button(page, "Back to registers").click();
  await expect(name).toBeFocused();
  await expect(name).toBeInViewport({ ratio: 1 });
  await expect(name).toHaveValue("9BAD");
  await expect(name).toHaveAttribute("aria-invalid", "true");
  await expect(registerIn(page, "MIDDLE")).toHaveCount(0);
  await name.fill("FIXED");
  await button(page, "Back to registers").click();
  await expect(registerIn(page, "FIXED")).toBeFocused();
  expect(await textOf(page)).toContain("FIXED @ 0x0");
});

test("a group inside a singleton and an array keeps the selected element through collapse and insertion", async ({
  page,
}) => {
  await open(
    page,
    `addrmap top { regfile { regfile { ${REG} CTRL; } port[3] @ 0x100 += 0x20; } block; };`,
  );
  const branch = page.getByRole("button", { name: /port \[2\]/u });
  await branch.click();
  await expect(registerIn(page, "CTRL")).toHaveAccessibleName(/0x0000_0140/u);
  await registerIn(page, "CTRL").press("m");
  await page.keyboard.type("Channel");
  await page.keyboard.press("Enter");
  await expect(button(page, "Channel, 1 register")).toBeVisible();
  await expect(branch).toHaveAttribute("aria-expanded", "true");
  await button(page, "Collapse all").click();
  const block = page.getByRole("button", { name: /block/u });
  await expect(block).toHaveAttribute("aria-expanded", "false");
  await expect(branch).toHaveCount(0);
  await button(page, "Expand all").click();
  await expect(registerIn(page, "CTRL")).toHaveAccessibleName(/0x0000_0140/u);
  await block.press("Enter");
  await expect(registerIn(page, "CTRL")).toHaveCount(0);
  await page.keyboard.press("n");
  await expect(box(page, "New register name")).toBeFocused();
  await page.keyboard.type("NEW");
  await page.keyboard.press("Enter");
  await expect(box(page, "Register name")).toHaveValue("NEW");
  await button(page, "Back to registers").click();
  await expect(registerIn(page, "NEW")).toHaveAccessibleName(/0x0000_0144/u);
});

test("on a phone, a user can select one register and group it without a keyboard shortcut", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await open(page, chip(200));
  await button(page, "Group registers").click();
  await registerIn(page, "DMA0_CTRL").click();
  await button(page, "Group…").click();
  await box(page, "Group name").fill("Bus");
  await button(page, "New group Bus").click();
  await expect(button(page, "Bus, 1 register")).toBeInViewport();
  await button(page, "Collapse all").click();
  await expect(button(page, "chip, 199 registers")).toBeInViewport();
  await button(page, "Expand all").click();
  await page.keyboard.press("End");
  await expect(registerIn(page, "DMA24_LIMIT")).toBeFocused();
  await expect(registerIn(page, "DMA24_LIMIT")).toBeInViewport();
});

test("selecting a source declaration reveals its group without expanding its neighbors", async ({
  page,
}) => {
  await open(page, GROUPS);
  await registerIn(page, "FIRST").focus();
  await page.keyboard.press("Control+e");
  await expect(editor(page)).toBeFocused();
  await button(page, "Collapse all").click();
  await expect(registerIn(page, "MIDDLE")).toHaveCount(0);
  await editor(page).getByText("MIDDLE @ 0x4").click();
  await expect(registerIn(page, "MIDDLE")).toBeInViewport();
  await expect(editor(page)).toBeFocused();
  await expect(registerIn(page, "LAST")).toHaveCount(0);
});

test("arrow keys step between collapsed groups and into an expanded group", async ({ page }) => {
  await open(page, GROUPS);
  await button(page, "Collapse all").click();
  await page.keyboard.press("Home");
  await expect(button(page, "Port, 1 register").first()).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(button(page, "Bus, 1 register")).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  await expect(registerIn(page, "MIDDLE")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(button(page, "Port, 1 register").last()).toBeFocused();
});
