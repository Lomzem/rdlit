import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { chip, copyOf, editor, expectNoStrip, fileIn, registerIn, typeFirst } from "./chip.ts";
import { look, openOnDisk, test } from "./support/disk.ts";

const LF = chip(3);
const NEXT = `// theirs\n${chip(4)}`;

function crlf(text: string) {
  return text.replaceAll("\n", "\r\n");
}

/** Types after a register, saves, and gives the file. */
async function typeAndSave(page: Page, path: string) {
  await editor(page).getByText("DMA0_MASK @").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" // typed");
  await page.keyboard.press("Control+s");
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
  return readFile(path, "utf8");
}

function withTyped(text: string) {
  return text.replace(/\} DMA0_MASK[^\r\n]*/u, "$& // typed");
}

for (const [name, first, next] of [
  ["CRLF to LF", crlf(LF), NEXT],
  ["LF to CRLF", LF, crlf(NEXT)],
  ["CRLF to LF and nothing else", crlf(LF), LF],
  ["CRLF to CRLF", crlf(LF), crlf(NEXT)],
  ["CRLF to both", crlf(LF), crlf("// theirs\n") + chip(4)],
  ["LF to LF", LF, NEXT],
] as const) {
  test(`the open source follows the file from ${name}`, async ({ page, disk }) => {
    const path = join(disk, "chip.rdl");
    await openOnDisk(page, path, first);
    await typeFirst(page, "");
    await writeFile(path, next);
    await look(page);
    await expect.poll(() => copyOf(page)).toBe(next);
    expect(await typeAndSave(page, path)).toBe(withTyped(next));
  });
}

for (const [how, isUndone] of [
  ["Reload", false],
  ["Apply", false],
  ["Apply", true],
] as const) {
  test(`the line ends of the disk after ${how}${isUndone ? " and Undo" : ""}`, async ({
    page,
    disk,
  }) => {
    const path = join(disk, "chip.rdl");
    await openOnDisk(page, path, crlf(LF));
    await registerIn(page, "DMA0_MASK").waitFor();
    await typeFirst(page, "/* mine */ ");
    await writeFile(path, LF);
    await look(page);
    if (how === "Reload") await page.getByRole("button", { name: "Reload" }).click();
    else {
      await page.getByRole("button", { name: "Compare" }).click();
      await page.getByRole("button", { name: "Disk LF" }).click();
      await page.getByRole("button", { name: "Apply" }).click();
    }
    await expectNoStrip(page);
    if (isUndone) await page.keyboard.press("Control+z");
    const mine = how === "Reload" ? LF : `/* mine */ ${isUndone ? crlf(LF) : LF}`;
    await expect.poll(() => copyOf(page)).toBe(mine);
    expect(await typeAndSave(page, path)).toBe(withTyped(mine));
  });
}
