import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import {
  box,
  choose,
  dropFile,
  expectNoStrip,
  expectStrip,
  fileIn,
  openRecent,
  registerIn,
  showRecent,
  textOf,
} from "./chip.ts";
import { look, openMore, openOnDisk, test, TEXT } from "./support/disk.ts";

const MINE = TEXT.replace("start[0:0] = 0x0", "start[0:0] = 0x1");
const THEIRS = `// theirs\n${TEXT}`;

function reset(page: Page) {
  return box(page, "start reset");
}

async function type(page: Page, value: string) {
  if ((await reset(page).count()) === 0) await registerIn(page, "DMA0_CTRL").click();
  await reset(page).fill(value);
}

/** Keeps what the Workers answer until the test wants it. */
async function holdAnswers(page: Page) {
  const workers = page.workers();
  for (const worker of workers) {
    await worker.evaluate(() => {
      const send = globalThis.postMessage;
      const held: unknown[] = [];
      const release = () => {
        globalThis.postMessage = send;
        for (const answer of held) send(answer);
      };
      Object.assign(globalThis, { postMessage: (answer: unknown) => held.push(answer), release });
    });
  }
  return async () => {
    for (const worker of workers) await worker.evaluate("release()");
  };
}

/** What the user gave to the map, but what the text does not have yet. */
const VALUES = {
  "a typed value": async (page: Page) => {
    await type(page, "1");
    return () => Promise.resolve();
  },
  "an edit that waits": async (page: Page) => {
    await type(page, "1");
    const release = await holdAnswers(page);
    await page.keyboard.press("Enter");
    return release;
  },
} as const;

for (const [what, give] of Object.entries(VALUES)) {
  test.describe(what, () => {
    test("goes to the file with a save", async ({ page, disk }) => {
      const path = join(disk, "chip.rdl");
      await openOnDisk(page, path);
      const release = await give(page);
      await page.getByRole("button", { name: "Save", exact: true }).click();
      await release();
      await expect.poll(() => readFile(path, "utf8")).toBe(MINE);
      await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
      await expect(reset(page)).toHaveValue("0x1");
    });

    for (const way of ["Recent", "New"]) {
      test(`stays in the file that ${way} closes`, async ({ page, disk }) => {
        await openOnDisk(page, join(disk, "chip.rdl"));
        const release = await give(page);
        if (way === "Recent") await page.getByRole("button", { name: "Close file" }).click();
        else await choose(page, way);
        await release();
        await expect(registerIn(page, "DMA0_CTRL")).toHaveCount(0);
        await reopen(page);
        await expect.poll(() => textOf(page)).toBe(MINE);
      });
    }

    test("stays in the file that Open closes", async ({ page, disk }) => {
      const dialogs = await openOnDisk(page, join(disk, "chip.rdl"));
      const release = await give(page);
      await openMore(page, dialogs, join(disk, "other.rdl"));
      await release();
      await expect(fileIn(page)).toHaveAccessibleName("other.rdl");
      await reopen(page);
      await expect.poll(() => textOf(page)).toBe(MINE);
    });
  });

  test.describe(`${what}, and another program wrote the file,`, () => {
    test("comes back with Undo after Reload", async ({ page, disk }) => {
      const path = join(disk, "chip.rdl");
      await openOnDisk(page, path);
      await reachConflict(page, path);
      const release = await give(page);
      await page.getByRole("button", { name: "Reload" }).click();
      await release();
      await expectNoStrip(page);
      expect(await textOf(page)).toBe(THEIRS);
      await page.keyboard.press("Control+z");
      expect(await textOf(page)).toBe(MINE.replace("mode[3:1] = 0x2", "mode[3:1] = 0x3"));
    });

    test("is one of the differences in Compare", async ({ page, disk }) => {
      const path = join(disk, "chip.rdl");
      await openOnDisk(page, path);
      await reachConflict(page, path);
      const release = await give(page);
      await page.getByRole("button", { name: "Compare" }).click();
      await release();
      const panel = page.getByRole("region", { name: "Compare chip.rdl" });
      const start = panel.getByRole("group", { name: "DMA0_CTRL start Reset" });
      await expect(start.getByRole("button", { name: /^Current/u })).toContainText("0x1");
      await panel.getByRole("button", { name: "Apply" }).click();
      await expectNoStrip(page);
      await page.keyboard.press("Control+s");
      await expect.poll(() => readFile(path, "utf8")).toContain("start[0:0] = 0x1");
    });

    test("from the time of Compare begins the choices again", async ({ page, disk }) => {
      const path = join(disk, "chip.rdl");
      await openOnDisk(page, path);
      await reachConflict(page, path);
      await registerIn(page, "DMA0_CTRL").click();
      await page.getByRole("button", { name: "Compare" }).click();
      const panel = page.getByRole("region", { name: "Compare chip.rdl" });
      await panel.getByRole("button", { name: /^Disk/u }).first().click();
      const release = await give(page);
      await panel.getByRole("button", { name: "Apply" }).click();
      await release();
      const start = panel.getByRole("group", { name: "DMA0_CTRL start Reset" });
      await expect(start).toBeVisible();
      await expect(panel.locator("[aria-pressed=true]", { hasText: "Disk" })).toHaveCount(0);
      await expect.poll(() => reset(page).inputValue()).toBe("0x1");
    });

    test("is still there after another tab took over", async ({ page, context, disk }) => {
      await openOnDisk(page, join(disk, "chip.rdl"));
      const other = await context.newPage();
      await openRecent(other);
      const release = await give(page);
      await other.getByRole("button", { name: "Take over" }).click();
      await expectStrip(page, "Read only · Open in another tab", ["Take over", "Save copy"]);
      await release();
      await expect(reset(page)).toHaveValue(/^(?:0x)?1$/u);
      expect(await textOf(other)).toBe(TEXT);
      await page.getByRole("button", { name: "Take over" }).click();
      await expectNoStrip(page);
      await reset(page).press("Enter");
      await expect.poll(() => textOf(page)).toBe(MINE);
    });
  });
}

async function reopen(page: Page) {
  if ((await fileIn(page).count()) > 0) await showRecent(page);
  await page
    .getByRole("listitem")
    .getByRole("button", { name: /^chip\.rdl/u })
    .click();
  await registerIn(page, "DMA0_CTRL").waitFor();
}

/** The user changed a value, and another program wrote the file. */
async function reachConflict(page: Page, path: string) {
  await registerIn(page, "DMA0_CTRL").click();
  await box(page, "mode reset").fill("3");
  await page.keyboard.press("Enter");
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl, unsaved");
  await writeFile(path, THEIRS);
  await look(page);
  await expect(page.getByRole("button", { name: "Reload" })).toBeVisible();
}

test("a wrong value stops a save, and stays in its box", async ({ page, disk }) => {
  const path = join(disk, "chip.rdl");
  await openOnDisk(page, path);
  await type(page, "0x");
  await page.getByRole("button", { name: "Next register", exact: true }).click();
  await expect(box(page, "Register name")).toHaveValue("DMA0_CTRL");
  await expect(reset(page)).toBeFocused();
  await expect(reset(page)).toHaveValue("0x");
  await page.keyboard.press("Control+s");
  await expect(reset(page)).toBeFocused();
  await expect(reset(page)).toHaveValue("0x");
  await expect(reset(page)).toHaveAttribute("aria-invalid", "true");
  await page.keyboard.press("Control+a");
  await page.keyboard.type("1");
  await page.keyboard.press("Control+s");
  await expect.poll(() => readFile(path, "utf8")).toBe(MINE);
});

test("the page asks once before it leaves a wrong value", async ({ page, disk }) => {
  await openOnDisk(page, join(disk, "chip.rdl"));
  await type(page, "0x");
  const asked: string[] = [];
  page.on("dialog", async (dialog) => {
    asked.push(dialog.message());
    await (asked.length === 1 ? dialog.dismiss() : dialog.accept());
  });
  await dropFile(page, TEXT, "other.rdl");
  await expect.poll(() => asked).toEqual(["Discard edits?"]);
  await expect(reset(page)).toBeFocused();
  await expect(reset(page)).toHaveValue("0x");
  await dropFile(page, TEXT, "other.rdl");
  await expect(fileIn(page)).toHaveAccessibleName("other.rdl");
  expect(asked).toHaveLength(2);
});
