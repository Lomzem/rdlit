import { open as openFile, readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import {
  caretLine,
  chip,
  choose,
  editor,
  expectNoStrip,
  expectStrips,
  fileIn,
  formatPanel,
  open,
  openRecent,
  registerIn,
  typeFirst,
} from "./chip.ts";

const UNTIDY = `addrmap chip {
  reg {
    field { sw = rw; } start[0:0] = 0x0;
      field { sw=rw; } mode[3:1] = 0x2;
  } CTRL @ 0x0;
  reg { field { sw = r; } busy[0:0]; } STATUS @ 0x4;
};
`;

/** The text of the document, which only an export gives as a whole. */
async function textIn(page: Page) {
  const download = page.waitForEvent("download");
  await choose(page, "Export SystemRDL");
  return readFile(await (await download).path(), "utf8");
}

async function exported(page: Page, command: string) {
  const download = page.waitForEvent("download");
  await choose(page, command);
  const file = await download;
  return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
}

test("the menu has the commands in their groups", async ({ page }) => {
  await open(page, chip(1));
  await fileIn(page).click();
  const items = page.locator("[role=menuitem], [role=separator]");
  const names = await items.evaluateAll((all) =>
    all.map((item) => (item.role === "separator" ? "-" : item.textContent.trim())),
  );
  expect(names.filter((name) => name !== "Save as…")).toEqual([
    "Open…",
    "Recent",
    "Paste…",
    "New",
    "Format…",
    "-",
    "Export SystemRDL",
    "Export JSON",
    "Export CSV",
    "-",
    expect.stringMatching(/^(?:Light|Dark)$/u),
    "Proportional source",
    "RedoCtrl Y",
    "Keys?",
  ]);
});

test("a low window shows every command of the menu", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 420 });
  await open(page, chip(1));
  await fileIn(page).click();
  await page.keyboard.press("End");
  const last = page.getByRole("menuitem", { name: "Keys" });
  await expect(last).toBeFocused();
  await expect(last).toBeInViewport({ ratio: 1 });
});

test.describe("Format", () => {
  test("shows a register with the chosen indentation, and Apply is one step of undo", async ({
    page,
  }) => {
    await open(page, UNTIDY);
    await registerIn(page, "CTRL").press("Enter");
    const field = page.locator("#field-1");
    await field.press("Control+Shift+f");
    const choice = (name: string) => formatPanel(page).getByRole("button", { name, exact: true });
    await expect(choice("2")).toHaveAttribute("aria-pressed", "true");
    await expect(choice("2")).toBeFocused();
    const sample = formatPanel(page).locator("pre");
    expect(await sample.textContent()).toBe(
      [
        "reg {",
        "  field {",
        "    sw = rw;",
        "  } start[0:0] = 0x0;",
        "  field {",
        "    sw = rw;",
        "  } mode[3:1] = 0x2;",
        "} CTRL @ 0x0;",
      ].join("\n"),
    );
    await choice("8").click();
    // The locator would compare the texts without their blanks.
    await expect
      .poll(() => sample.textContent())
      .toContain("\n        field {\n                sw = rw;\n        } start[0:0]");
    await choice("Apply").click();
    await expect(formatPanel(page)).toHaveCount(0);
    await expect(field).toBeFocused();
    const text = await textIn(page);
    expect(text.split("\n").slice(0, 4)).toEqual([
      "addrmap chip {",
      "        reg {",
      "                field {",
      "                        sw = rw;",
    ]);
    expect(text.replaceAll(/\s/gu, "")).toBe(UNTIDY.replaceAll(/\s/gu, ""));
    await expect(field).toBeVisible();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+z");
    expect(await textIn(page)).toBe(UNTIDY);
    await expect(page.getByRole("button", { name: "Undo" })).toBeDisabled();
  });

  for (const width of [1440, 1000]) {
    test(`leaves the caret and the view of the source where they are at ${width}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      // Each register gets more lines, so a view that stays at its pixels shows another part.
      await open(page, chip(400));
      await page.keyboard.press("/");
      await page.keyboard.type("DMA30_MASK");
      await page.keyboard.press("Enter");
      await page.keyboard.press("Control+e");
      const name = editor(page).locator(".cm-line", { hasText: /\} DMA30_MASK/u });
      await name.click();
      await page.keyboard.press("Home");
      const place = async () => Math.round((await name.boundingBox())?.y ?? -1);
      const [line, top] = [await caretLine(page), await place()];
      await page.keyboard.press("Control+Shift+f");
      await formatPanel(page).getByRole("button", { name: "Apply" }).click();
      await expect(formatPanel(page)).toHaveCount(0);
      await expect(editor(page)).toBeFocused();
      await expect.poll(async () => Math.abs((await place()) - top)).toBeLessThan(28);
      const after = await caretLine(page);
      expect(Number(after)).toBeGreaterThan(Number(line) + 200);
      await page.keyboard.press("Control+z");
      await expect.poll(() => caretLine(page)).toBe(line);
      await expect.poll(async () => Math.abs((await place()) - top)).toBeLessThan(28);
      await page.keyboard.type("Q");
      await expect(editor(page)).toContainText("Q} DMA30_MASK");
    });
  }
});

/** Holds each new Worker of the formatter until the test lets them go. */
async function holdFormatter(page: Page) {
  const held: (() => void)[] = [];
  const isWorker = (url: URL) => /\/worker[^/]*\.js$/u.test(url.pathname);
  await page.route(isWorker, async (route) => {
    await new Promise<void>((resolve) => held.push(resolve));
    // The page can have stopped the Worker.
    await route.continue().catch(() => undefined);
  });
  return {
    count: () => held.length,
    release: async () => {
      await page.unroute(isWorker);
      for (const go of held) go();
    },
  };
}

test.describe("Format of a large file", () => {
  const strip = (page: Page) => page.getByRole("status").filter({ hasText: "Formatting" });

  test("tells that it works, moves nothing, and starts once", async ({ page }) => {
    await open(page, chip(40));
    const names = page.locator("[data-node]");
    const before = await names.evaluateAll((all) =>
      all.map((one) => one.getBoundingClientRect().y),
    );
    const formatter = await holdFormatter(page);
    await page.keyboard.press("Control+Shift+f");
    await page.keyboard.press("Control+Shift+f");
    await expect(strip(page)).toHaveText("◷Formatting chip.rdl…");
    const after = await names.evaluateAll((all) => all.map((one) => one.getBoundingClientRect().y));
    expect(after).toEqual(before);
    await fileIn(page).click();
    await expect(page.getByRole("menuitem", { name: "Format…" })).toBeDisabled();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+Shift+f");
    expect(formatter.count()).toBe(1);
    await formatter.release();
    await expect(formatPanel(page)).toHaveCount(1);
    await expect(strip(page)).toHaveCount(0);
  });

  for (const [way, stop] of [
    ["Escape", (page: Page) => page.keyboard.press("Escape")],
    ["Close", (page: Page) => page.getByRole("button", { name: "Close" }).click()],
    ["an edit", (page: Page) => typeFirst(page, " ")],
  ] as const) {
    test(`${way} stops it before the first layout`, async ({ page }) => {
      await open(page, UNTIDY);
      const idle = page.workers().length;
      const formatter = await holdFormatter(page);
      await page.keyboard.press("Control+Shift+f");
      await expect(strip(page)).toBeVisible();
      await expect.poll(() => page.workers().length).toBe(idle + 1);
      await stop(page);
      await expect(strip(page)).toHaveCount(0);
      await expect.poll(() => page.workers().length).toBe(idle);
      await formatter.release();
      // The next one starts, and it is about the text of now.
      await page.keyboard.press("Control+Shift+f");
      await formatPanel(page).getByRole("button", { name: "Apply" }).click();
      expect((await textIn(page)).replaceAll(/\s/gu, "")).toBe(UNTIDY.replaceAll(/\s/gu, ""));
    });
  }

  test("Apply waits for the chosen indentation, and shows it", async ({ page }) => {
    await open(page, UNTIDY);
    await page.keyboard.press("Control+Shift+f");
    const panel = formatPanel(page);
    const apply = panel.getByRole("button", { name: "Apply" });
    await expect(apply).toBeEnabled();
    const idle = page.workers().length;
    const formatter = await holdFormatter(page);
    await panel.getByRole("button", { name: "8", exact: true }).click();
    await apply.click();
    await expect(apply).toBeDisabled();
    await expect(panel).toHaveAttribute("aria-busy", "true");
    await panel.getByRole("button", { name: "4", exact: true }).click();
    await panel.getByRole("button", { name: "8", exact: true }).click();
    await expect.poll(() => page.workers().length).toBe(idle + 1);
    await formatter.release();
    await expect(apply).toBeEnabled();
    await apply.click();
    await expect(panel).toHaveCount(0);
    expect(await textIn(page)).toContain("\n        reg {\n                field {");
  });

  test("closing the panel stops the work for the chosen indentation", async ({ page }) => {
    await open(page, UNTIDY);
    const idle = page.workers().length;
    await page.keyboard.press("Control+Shift+f");
    await expect(formatPanel(page)).toBeVisible();
    await expect.poll(() => page.workers().length).toBe(idle);
    const formatter = await holdFormatter(page);
    await formatPanel(page).getByRole("button", { name: "8", exact: true }).click();
    await formatPanel(page).getByRole("button", { name: "Apply" }).click();
    await expect.poll(() => page.workers().length).toBe(idle + 1);
    await page.keyboard.press("Escape");
    await expect(formatPanel(page)).toHaveCount(0);
    await expect.poll(() => page.workers().length).toBe(idle);
    await formatter.release();
    await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
  });
});

test("the panel of a small file is as high as what it shows", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, UNTIDY);
  await page.keyboard.press("Control+Shift+f");
  const panel = await formatPanel(page).boundingBox();
  const sample = await formatPanel(page).locator("pre").boundingBox();
  const end = (sample?.y ?? 0) + (sample?.height ?? 0);
  expect((panel?.y ?? 0) + (panel?.height ?? 0) - end).toBeLessThan(40);
});

test("the source has the text of the document after an undo of many changes", async ({ page }) => {
  await open(page, UNTIDY);
  await page.keyboard.press("Control+e");
  await page.keyboard.press("Control+Shift+f");
  await formatPanel(page).getByRole("button", { name: "Apply" }).click();
  await expect(editor(page)).toBeFocused();
  await page.keyboard.press("Control+z");
  await page.keyboard.press("Control+End");
  await page.keyboard.type("// end");
  const lines = await editor(page).locator(".cm-line").allTextContents();
  expect(lines.join("\n")).toBe(`${UNTIDY}// end`);
  expect(await textIn(page)).toBe(`${UNTIDY}// end`);
});

test.describe("Format does nothing", () => {
  test("to a text with a syntax error, and leads to the error", async ({ page }) => {
    const broken = UNTIDY.replace("0x2;", "0x2");
    await open(page, broken);
    await page.keyboard.press("Control+Shift+f");
    await expectStrips(page, [/Missing ;/u, "Not formatted · Syntax error"]);
    await expect(formatPanel(page)).toHaveCount(0);
    expect(await textIn(page)).toBe(broken);
    await page.keyboard.press("Escape");
    await expect(page.getByText("Not formatted")).toHaveCount(0);
    await choose(page, "Format…");
    await page.getByRole("button", { name: "Go to" }).click();
    await expect(editor(page)).toBeFocused();
    await expect.poll(() => caretLine(page)).toBe("4");
    await page.keyboard.press("End");
    await page.keyboard.type(";");
    await expect(page.getByText("Not formatted")).toHaveCount(0);
  });

  test("to a text that changes under it", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 800 });
    await open(page, UNTIDY);
    await page.keyboard.press("Control+e");
    await page.keyboard.press("Control+Shift+f");
    await expect(formatPanel(page)).toBeVisible();
    await editor(page).press("a");
    await expect(formatPanel(page)).toHaveCount(0);
  });

  test("in a tab that reads along", async ({ page: writer, context }) => {
    await open(writer, UNTIDY);
    const page = await context.newPage();
    await openRecent(page);
    await page.locator("[data-node]").first().waitFor();
    await page.keyboard.press("Control+Shift+f");
    await expect(page.locator(".strip .flash")).toBeVisible();
    await expect(formatPanel(page)).toHaveCount(0);
    await fileIn(page).click();
    await expect(page.getByRole("menuitem", { name: "Format…" })).toBeDisabled();
  });
});

test.describe("Export", () => {
  test("gives the text of the page byte for byte, and it is no save", async ({ page }) => {
    const text = `\uFEFF${UNTIDY.replaceAll("\n", "\r\n")}`;
    await open(page, text);
    await page.keyboard.press("Control+e");
    await expect(editor(page)).toBeFocused();
    await page.keyboard.press("Control+Home");
    await page.keyboard.type("// é");
    const file = await exported(page, "Export SystemRDL");
    expect(file.name).toBe("chip.rdl");
    expect(file.bytes.toString()).toBe(text.replace("\uFEFF", "\uFEFF// é"));
    await expect(fileIn(page)).toHaveAccessibleName("chip.rdl, unsaved");
    await expect(page.locator("main")).not.toContainText(/saved/iu);
  });

  test("gives the map of the text at that moment as JSON and as CSV", async ({ page }) => {
    await open(page, UNTIDY);
    await page.keyboard.press("Control+e");
    await editor(page).getByText("STATUS @ 0x4").click();
    await page.keyboard.press("End");
    await page.keyboard.type(
      "\nreg { field { sw = rw; onwrite = woclr; } e[7:4] = 0xA; } LATE[2];",
    );
    const json = await exported(page, "Export JSON");
    expect(json.name).toBe("chip.json");
    expect(JSON.parse(json.bytes.toString())).toMatchObject({
      schemaVersion: 1,
      complete: true,
      roots: [{ name: "chip", children: [{ path: "chip.CTRL" }, { path: "chip.LATE" }, {}] }],
    });
    const csv = await exported(page, "Export CSV");
    expect(csv.name).toBe("chip.csv");
    expect(csv.bytes.toString().split("\r\n")).toEqual([
      "Register,Address,Field,Bits,SW,HW,Reset",
      "CTRL,0x0,start,0,rw,rw,0x0",
      "CTRL,0x0,mode,3:1,rw,rw,0x2",
      "STATUS,0x4,busy,0,r,rw,",
      "LATE[0],0x8,e,7:4,w1c,rw,0xA",
      "LATE[1],0xC,e,7:4,w1c,rw,0xA",
      "",
    ]);
    await expectNoStrip(page);
  });

  test("writes a map as JSON that no string can hold", async ({ page }) => {
    test.setTimeout(60_000);
    // With a line for each value, this is more than the 512 MiB that a string of Chromium takes.
    const count = 14_000;
    await open(page, chip(count));
    const download = page.waitForEvent("download", { timeout: 40_000 });
    await choose(page, "Export JSON");
    const file = await openFile(await (await download).path());
    const { size } = await file.stat();
    const end = await file.read({ buffer: Buffer.alloc(4), position: size - 4 });
    await file.close();
    expect(size).toBeGreaterThan(count * 15_000);
    expect(end.buffer.toString()).toBe("]\n}\n");
  });

  for (const command of ["Export JSON", "Export CSV"]) {
    test(`${command} refuses an incomplete map with the reason`, async ({ page }) => {
      await open(page, UNTIDY.replace("sw = r;", "sw = rx;"));
      let downloads = 0;
      page.on("download", () => (downloads += 1));
      await choose(page, command);
      const reason = "Not exported · Export requires a complete register map";
      await expectStrips(page, [/^STATUS 6:/u, reason]);
      expect(downloads).toBe(0);
    });
  }

  test("a tab that reads along exports too", async ({ page: writer, context }) => {
    await open(writer, UNTIDY);
    const page = await context.newPage();
    await openRecent(page);
    const { bytes } = await exported(page, "Export CSV");
    expect(bytes.toString()).toContain("STATUS,0x4,busy");
  });
});
