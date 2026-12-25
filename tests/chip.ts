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
export function copyOf(page: Page) {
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

/**
 * The source takes each change of the document, but a new one starts with the whole text. Both are
 * read in one task, so that no answer of the Worker comes between them. The lines that it draws have
 * to be in that text too.
 */
export async function expectSource(page: Page) {
  const { shown, whole, strange } = await page.evaluate(async () => {
    const event = { bubbles: true, cancelable: true, composed: true, ctrlKey: true };
    const { body } = document;
    const source = () =>
      body.querySelector(".editor")?.shadowRoot?.querySelector<HTMLElement>(".cm-content");
    const copy = () => {
      const clipboardData = new DataTransfer();
      source()?.focus();
      source()?.dispatchEvent(new KeyboardEvent("keydown", { ...event, key: "a" }));
      source()?.dispatchEvent(new ClipboardEvent("copy", { ...event, clipboardData }));
      return clipboardData.getData("text/plain");
    };
    const toggle = async (isOpen: boolean) => {
      body.dispatchEvent(new KeyboardEvent("keydown", { ...event, key: "e" }));
      for (let turn = 0; turn < 1000 && Boolean(source()) !== isOpen; turn += 1) {
        await Promise.resolve();
      }
      return Boolean(source()) === isOpen;
    };
    const text = copy();
    const lines = new Set(text.split(/\r?\n/u));
    // A line outside the view, which the editor draws only for the caret, keeps its CR.
    const drawn = [...(source()?.querySelectorAll(".cm-line") ?? [])].map((line) =>
      line.textContent.replace(/\r$/u, ""),
    );
    const isNew = (await toggle(false)) && (await toggle(true));
    return {
      shown: text,
      whole: isNew ? copy() : "The source did not open again in one task.",
      strange: drawn.filter((line) => !lines.has(line)),
    };
  });
  expect(strange).toEqual([]);
  expect(whole).toBe(shown);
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
