import { expect, test as base, type Page } from "@playwright/test";

const NAMES = ["CTRL", "STATUS", "MASK", "CLEAR", "ENABLE", "TIMER", "COUNT", "LIMIT"];

function register(name: string, address: number) {
  return `  reg {
    field { sw = rw; hw = r; } start[0:0] = 0x0;
    field { sw = rw; hw = r; } mode[3:1] = 0x2;
    field { sw = r; hw = w; } ${name.toLowerCase()}_value[31:16] = 0x0;
  } ${name} @ 0x${address.toString(16)};\n`;
}

/** Registers with the names DMA0_CTRL, DMA0_STATUS and so on. */
export function chip(count: number) {
  const registers = Array.from({ length: count }, (_, index) => {
    const unit = Math.floor(index / NAMES.length);
    return register(`DMA${unit}_${NAMES[index % NAMES.length]}`, 0x20210000 + index * 4);
  });
  return `addrmap chip {\n${registers.join("")}};\n`;
}

/** The page shows its buttons when they work, or the last document. */
export async function start(page: Page) {
  await page.goto("/");
  await page.getByRole("button").first().waitFor();
}

export async function pickFile(page: Page, content: string | Buffer) {
  await page.locator("input[type=file]").setInputFiles({
    name: "chip.rdl",
    mimeType: "text/plain",
    buffer: Buffer.from(content),
  });
}

export async function open(page: Page, text: string) {
  await start(page);
  await pickFile(page, text);
  await page.locator("[data-node]").first().waitFor();
}

export function registerIn(page: Page, name: string) {
  return page.getByRole("button", { name: new RegExp(`^${name},`, "u") });
}

/** The box with the name of a field in the open register. */
export function fieldIn(page: Page, name: string) {
  return page.getByRole("textbox", { name: `${name} name`, exact: true });
}

export function editor(page: Page) {
  return page.getByRole("textbox", { name: "SystemRDL" });
}

/** The whole text of the editor, which draws only the lines in view. */
function copyOf(page: Page) {
  // Both events go in one task, so that a new map cannot move the caret between them.
  return editor(page).evaluate((content: HTMLElement) => {
    content.focus();
    const event = { bubbles: true, cancelable: true, composed: true };
    content.dispatchEvent(new KeyboardEvent("keydown", { ...event, key: "a", ctrlKey: true }));
    const clipboardData = new DataTransfer();
    content.dispatchEvent(new ClipboardEvent("copy", { ...event, clipboardData }));
    return clipboardData.getData("text/plain");
  });
}

/** The source takes each change of the document, but a new one starts with the whole text. */
export async function expectSource(page: Page) {
  const shown = await copyOf(page);
  await page.keyboard.press("Control+e");
  await expect(editor(page)).toHaveCount(0);
  await page.keyboard.press("Control+e");
  expect(await copyOf(page)).toBe(shown);
}

/** Each test that ends with an open source also checks that the source shows the document. */
export const test = base.extend<{ readonly source: void }>({
  source: [
    async ({ context }, use) => {
      await use();
      for (const page of context.pages()) {
        if ((await editor(page).count()) === 1) await expectSource(page);
      }
    },
    { auto: true },
  ],
});

/** The text of the file, from the source beside the map. */
export async function textOf(page: Page) {
  await page.keyboard.press("Control+e");
  const lines = await editor(page).locator(".cm-line").allTextContents();
  await page.keyboard.press("Control+e");
  await expect(editor(page)).toHaveCount(0);
  return lines.join("\n");
}

export function box(page: Page, name: string) {
  return page.getByRole("textbox", { name, exact: true });
}

export function strip(page: Page) {
  return page.locator(".foot");
}
