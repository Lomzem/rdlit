import { expect, type Page } from "@playwright/test";
import { box, editor, expectSource, open, registerIn, strip, test } from "./chip.ts";

const FIELD = "field { sw = rw; hw = r; }";
const NAMES = ["R0", "R1", "R2"];
/** The first folder of a file also declares its property, far from the register. */
const TEXT = `addrmap top {
${NAMES.map((name, index) => `  reg {\n    ${FIELD} F[0:0] = 0;\n  } ${name} @ 0x${index * 4};\n`).join("")}};
`;

async function moveToFolder(page: Page, name: string, folder: string) {
  await registerIn(page, name).focus();
  await page.keyboard.press("m");
  await page.keyboard.type(folder);
  await page.keyboard.press("Enter");
  await expect(strip(page)).toContainText("Move 1");
}

test("a step of undo with several changes gives the open source its text back", async ({
  page,
}) => {
  await open(page, TEXT);
  await page.keyboard.press("Control+e");
  await moveToFolder(page, "R1", "Alpha");
  await expect(editor(page)).toContainText("property doc_group");
  await page.keyboard.press("Control+z");
  await expect(editor(page)).not.toContainText("doc_group");
  await expectSource(page);
  await editor(page).getByText("F[0:0]").first().click();
  await page.keyboard.press("End");
  for (let key = 0; key < 5; key += 1) await page.keyboard.press("Backspace");
  await expectSource(page);
  await expect(editor(page)).toContainText("F[0:");
});

/** Numbers that look random, and are the same in each run. */
function randomFrom(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((state / 2_147_483_648) * below);
  };
}

const STEPS = 14;
const ACTIONS: readonly ((page: Page, random: (below: number) => number) => Promise<void>)[] = [
  async (page, random) => {
    const name = NAMES[random(NAMES.length)] ?? "";
    await moveToFolder(page, name, `Folder${random(9)}`);
  },
  async (page, random) => {
    await registerIn(page, NAMES[random(NAMES.length)] ?? "").focus();
    await page.keyboard.press("Enter");
    await box(page, "F name").waitFor();
    await box(page, "F reset").fill(String(random(2)));
    await page.keyboard.press("Enter");
  },
  async (page, random) => {
    await editor(page).getByText("F[0:0]").nth(random(NAMES.length)).click();
    await page.keyboard.press("End");
    await page.keyboard.type(` // ${random(100)}`);
  },
  (page) => page.keyboard.press("Control+z"),
  (page) => page.keyboard.press("Control+z"),
  (page) => page.keyboard.press("Control+Shift+z"),
];

for (const seed of [1, 2, 3]) {
  test(`the open source shows the document after each of many steps, ${seed}`, async ({ page }) => {
    const random = randomFrom(seed);
    await open(page, TEXT);
    await page.keyboard.press("Control+e");
    for (let step = 0; step < STEPS; step += 1) {
      await ACTIONS[random(ACTIONS.length)]?.(page, random);
      await expect(page.getByLabel("Reading")).toHaveCount(0);
      await expectSource(page);
    }
  });
}
