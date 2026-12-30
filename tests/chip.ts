import { readFile } from "node:fs/promises";
import { expect, test as base, type Locator, type Page } from "@playwright/test";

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
  return page.locator(".strip", { has: page.getByRole("status") });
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
    for (const [index, one] of boxes.slice(1).entries()) {
      expect((one?.y ?? Infinity) + (one?.height ?? 0)).toBeLessThanOrEqual(boxes[index]?.y ?? 0);
    }
  }).toPass({ timeout: 3000 });
}

/** What the only strip at the bottom says and offers. */
export async function expectStrip(page: Page, fact: string | RegExp, actions: readonly string[]) {
  const shown = stripIn(page);
  await expect(shown.getByRole("status")).toHaveText(fact);
  await expect(shown.getByRole("button")).toHaveText([...actions]);
}

export async function showRecent(page: Page) {
  await page.getByRole("button", { name: "Close file" }).click();
  await page.getByRole("heading", { name: "Recent files" }).waitFor();
}

export function registerIn(page: Page, name: string) {
  return page.getByRole("button", { name: new RegExp(`^${name},`, "u") });
}

/** The box with the name of a field in the open register. */
export function fieldIn(page: Page, name: string) {
  return page.getByRole("textbox", { name: `${name} name`, exact: true });
}

export async function expectFieldRow(
  page: Page,
  name: string,
  values: { bits: string; sw: string; hw: string; reset: string },
) {
  const field = fieldIn(page, name);
  const row = page.getByRole("row").filter({ has: field });
  await expect(row).toBeVisible();
  await expect(field).toHaveValue(name);
  const control = (role: "textbox" | "combobox", label: string) =>
    row.getByRole(role, { name: `${name} ${label}`, exact: true });
  await expect(control("textbox", "bits")).toHaveValue(values.bits);
  await expect(control("combobox", "SW")).toHaveValue(values.sw);
  await expect(control("combobox", "HW")).toHaveValue(values.hw);
  await expect(control("textbox", "reset")).toHaveValue(values.reset);
  return row;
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

export async function holdReplies(page: Page) {
  const [worker] = page.workers();
  if (!worker) throw new Error("Missing compiler");
  const release = await worker.evaluateHandle(() => {
    const post = postMessage;
    const replies: unknown[][] = [];
    globalThis.postMessage = (...args: unknown[]) => {
      replies.push(args);
    };
    return () => {
      globalThis.postMessage = post;
      for (const args of replies) Reflect.apply(post, globalThis, args);
    };
  });
  return () => release.evaluate((send) => send());
}

function canClose() {
  return dispatchEvent(new Event("beforeunload", { cancelable: true }));
}

/** The page asks before it closes as long as storage does not have the last edits. */
export function untilStored(page: Page) {
  return expect.poll(() => page.evaluate(canClose)).toBe(true);
}

export async function openCommands(page: Page) {
  await fileIn(page).click();
  await page.getByRole("menuitem", { name: "Commands" }).click();
  await expect(page.getByRole("combobox", { name: "Commands" })).toBeFocused();
}

export async function choose(page: Page, command: string) {
  if (command === "Keys") return page.getByRole("button", { name: "Shortcut keys" }).click();
  if (command.startsWith("Export ")) {
    await fileIn(page).click();
    return page.getByRole("menuitem", { name: command }).click();
  }
  await openCommands(page);
  const commands = page.getByRole("listbox", { name: "Commands" });
  return commands.getByRole("option", { name: command, exact: true }).click();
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

/** Firefox gives a copy event from a script no data. */
export function canCopy(browserName: string) {
  return browserName !== "firefox";
}

/** Each test that ends with an open source also checks that the source shows the document. */
export const test = base.extend<{ readonly source: void }>({
  source: [
    async ({ context, browserName }, use) => {
      await use();
      if (!canCopy(browserName)) return;
      for (const page of context.pages()) {
        if ((await editor(page).count()) === 1) await expectSource(page);
      }
    },
    { auto: true },
  ],
});

export async function exportedSource(page: Page) {
  const download = page.waitForEvent("download");
  await choose(page, "Export SystemRDL");
  return readFile(await (await download).path(), "utf8");
}

/** Only the mounted lines. Use exportedSource for documents larger than the editor viewport. */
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

/** Holds a finger on a register until the strip has it. */
export async function hold(page: Page, name: string) {
  const place = await registerIn(page, name).boundingBox();
  const touch = { x: (place?.x ?? 0) + 40, y: (place?.y ?? 0) + 20 };
  const client = await page.context().newCDPSession(page);
  await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [touch] });
  await expect(strip(page)).toContainText("1 register");
  await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}
