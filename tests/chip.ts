import { expect, type Page } from "@playwright/test";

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
