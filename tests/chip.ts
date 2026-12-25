import { expect, type Locator, type Page } from "@playwright/test";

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

/** The page shows its buttons before they work. */
export async function start(page: Page) {
  await page.goto("/");
  await page.locator("#svelte-announcer").waitFor({ state: "attached" });
}

/** Drops a file on the page, which gets no handle for it. */
export async function dropFile(page: Page, content: string | Buffer, name = "chip.rdl") {
  const bytes = Buffer.from(content).toString("base64");
  await page.evaluate(
    ([base64, fileName]) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([Uint8Array.fromBase64(base64)], fileName));
      dispatchEvent(new DragEvent("drop", { dataTransfer: transfer, cancelable: true }));
    },
    [bytes, name] as const,
  );
}

export async function open(page: Page, text: string) {
  await start(page);
  await dropFile(page, text);
  await page.locator("[data-node]").first().waitFor();
}

/** The button with the name of the open file, which tells whether it has unsaved edits. */
export function fileIn(page: Page) {
  return page.locator("header").getByRole("button", { name: /\.rdl/u });
}

/** Opens a file from the list of the start page. */
export async function openRecent(page: Page, name = "chip.rdl") {
  await start(page);
  await page
    .getByRole("listitem")
    .getByRole("button", { name: new RegExp(`^${name}`, "u") })
    .click();
  await fileIn(page).waitFor();
}

function stripIn(page: Page) {
  return page.locator(".strip", { has: page.locator(".fact") });
}

export function expectNoStrip(page: Page) {
  return expect(stripIn(page)).toHaveCount(0);
}

/** What several strips say, from the bottom up. Each one stands on the one before. */
export function expectStrips(page: Page, facts: readonly (string | RegExp)[]) {
  return expect(stripIn(page).getByRole("status")).toHaveText([...facts]);
}

/** Checks that no strip covers another one or this element. */
export function expectAboveStrips(page: Page, element: Locator) {
  return expect(async () => {
    const strips = await stripIn(page).all();
    const boxes = await Promise.all([...strips, element].map((each) => each.boundingBox()));
    expect(boxes.length).toBeGreaterThan(1);
    for (const [index, box] of boxes.slice(1).entries()) {
      expect((box?.y ?? Infinity) + (box?.height ?? 0)).toBeLessThanOrEqual(boxes[index]?.y ?? 0);
    }
  }).toPass({ timeout: 3000 });
}

/** What the only strip at the bottom says and offers. */
export async function expectStrip(page: Page, fact: string | RegExp, actions: readonly string[]) {
  const strip = stripIn(page);
  await expect(strip.getByRole("status")).toHaveText(fact);
  await expect(strip.getByRole("button")).toHaveText([...actions]);
}

export async function showRecent(page: Page) {
  await fileIn(page).click();
  await page.getByRole("menuitem", { name: "Recent" }).click();
  await page.getByRole("heading", { name: "Recent files" }).waitFor();
}

export function registerIn(page: Page, name: string) {
  return page.getByRole("button", { name: new RegExp(`^${name},`, "u") });
}

export function editor(page: Page) {
  return page.getByRole("textbox", { name: "SystemRDL" });
}

/** Types at the start of the text. */
export async function typeFirst(page: Page, text: string) {
  if ((await editor(page).count()) === 0) await page.keyboard.press("Control+e");
  await editor(page).focus();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type(text);
}

function canClose() {
  return dispatchEvent(new Event("beforeunload", { cancelable: true }));
}

/** The page asks before it closes as long as storage does not have the last edits. */
export function untilStored(page: Page) {
  return expect.poll(() => page.evaluate(canClose)).toBe(true);
}

/** Runs a command of the menu. */
export async function choose(page: Page, command: string) {
  await fileIn(page).click();
  await page.getByRole("menuitem", { name: command }).click();
}

/** The panel that shows a new layout. */
export function formatPanel(page: Page) {
  return page.getByRole("region", { name: "Format" });
}

/** The line of the caret, from the source that shows it. */
export function caretLine(page: Page) {
  return editor(page).evaluate((content) => {
    const root = content.getRootNode();
    if (!(root instanceof ShadowRoot)) return "";
    const caret = root.querySelector(".cm-activeLineGutter");
    return caret?.textContent ?? "";
  });
}
