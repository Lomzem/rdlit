import { open as openFile, readFile } from "node:fs/promises";
import { expect, type Page } from "@playwright/test";
import {
  canCopy,
  caretLine,
  chip,
  choose,
  copyOf,
  editor,
  expectNoStrip,
  expectStrips,
  exportedSource as textIn,
  fileIn,
  formatPanel,
  open,
  openCommands,
  openRecent,
  registerIn,
  test,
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

async function exported(page: Page, command: string) {
  const download = page.waitForEvent("download");
  await choose(page, command);
  const file = await download;
  return { name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
}

test("the file menu offers saving, exports, the theme and Commands", async ({
  page,
  browserName,
}) => {
  await open(page, chip(1));
  await fileIn(page).click();
  await expect(page.getByRole("menuitem")).toHaveText([
    ...(browserName === "firefox" ? [] : ["Save as…"]),
    "Export SystemRDL",
    "Export JSON",
    "Export CSV",
    /^(?:Light|Dark)\s*$/u,
    "Commands Ctrl K",
  ]);
});

test("Commands opens from the file menu and Escape returns to the filename", async ({ page }) => {
  await open(page, chip(1));
  await openCommands(page);
  await page.keyboard.type("js");
  await expect(page.getByRole("option", { name: "Export JSON" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(fileIn(page)).toBeFocused();
  await expect(page.getByRole("menu")).toHaveCount(0);
});

test("End reaches the last command in a low window before the next frame", async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 420 });
  await page.clock.install({ time: 0 });
  await open(page, chip(1));
  await page.clock.pauseAt(60_000);
  await fileIn(page).click();
  await page.keyboard.press("End");
  const last = page.getByRole("menuitem", { name: "Commands" });
  await expect(last).toBeFocused();
  await page.clock.resume();
  await page.evaluate(() => new Promise(requestAnimationFrame));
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

function isWorker(url: URL) {
  return /\/worker[^/]*\.js$/u.test(url.pathname);
}

/** Counts the Workers that the page started and did not stop. */
async function countWorkers(page: Page) {
  await page.addInitScript(() => {
    const live = new Set<Worker>();
    globalThis.Worker = class extends Worker {
      constructor(...given: ConstructorParameters<typeof Worker>) {
        super(...given);
        live.add(this);
      }
      override terminate() {
        live.delete(this);
        super.terminate();
      }
    };
    Object.assign(globalThis, { liveWorkers: () => live.size });
  });
  return () => page.evaluate("liveWorkers()");
}

/** Holds each new Worker of the formatter until the test lets them go. */
async function holdFormatter(page: Page) {
  const held: (() => void)[] = [];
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

function working(page: Page) {
  return page.getByRole("status").filter({ hasText: "Formatting" });
}

/** Where each row of the map starts. */
function rowTops(page: Page) {
  return page
    .locator("[data-node]")
    .evaluateAll((all) => all.map((one) => one.getBoundingClientRect().y));
}

test.describe("Format of a large file", () => {
  test("tells that it works, moves nothing, and starts once", async ({ page }) => {
    await open(page, chip(40));
    const before = await rowTops(page);
    const formatter = await holdFormatter(page);
    await page.keyboard.press("Control+Shift+f");
    await page.keyboard.press("Control+Shift+f");
    await expect(working(page)).toContainText("Formatting chip.rdl…");
    expect(await rowTops(page)).toEqual(before);
    await openCommands(page);
    await expect(page.getByRole("option", { name: "Format…" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+Shift+f");
    expect(formatter.count()).toBe(1);
    await formatter.release();
    await expect(formatPanel(page)).toHaveCount(1);
    await expect(working(page)).toHaveCount(0);
  });

  for (const [way, stop] of [
    ["Escape", (page: Page) => page.keyboard.press("Escape")],
    ["Close", (page: Page) => page.getByRole("button", { name: "Close", exact: true }).click()],
    ["an edit", (page: Page) => typeFirst(page, " ")],
  ] as const) {
    test(`${way} stops it before the first layout`, async ({ page }) => {
      const workers = await countWorkers(page);
      await open(page, UNTIDY);
      const idle = Number(await workers());
      const formatter = await holdFormatter(page);
      await page.keyboard.press("Control+Shift+f");
      await expect(working(page)).toBeVisible();
      await expect.poll(workers).toBe(idle + 1);
      await stop(page);
      await expect(working(page)).toHaveCount(0);
      await expect.poll(workers).toBe(idle);
      await formatter.release();
      // The next one starts, and it is about the text of now.
      await page.keyboard.press("Control+Shift+f");
      await formatPanel(page).getByRole("button", { name: "Apply" }).click();
      expect((await textIn(page)).replaceAll(/\s/gu, "")).toBe(UNTIDY.replaceAll(/\s/gu, ""));
    });
  }

  test("Apply waits for the chosen indentation, and shows it", async ({ page }) => {
    const workers = await countWorkers(page);
    await open(page, UNTIDY);
    await page.keyboard.press("Control+Shift+f");
    const panel = formatPanel(page);
    const apply = panel.getByRole("button", { name: "Apply" });
    await expect(apply).toBeEnabled();
    const idle = Number(await workers());
    const formatter = await holdFormatter(page);
    await panel.getByRole("button", { name: "8", exact: true }).click();
    await apply.click();
    await expect(apply).toBeDisabled();
    await expect(panel).toHaveAttribute("aria-busy", "true");
    await panel.getByRole("button", { name: "4", exact: true }).click();
    await panel.getByRole("button", { name: "8", exact: true }).click();
    await expect.poll(workers).toBe(idle + 1);
    await formatter.release();
    await expect(apply).toBeEnabled();
    await apply.click();
    await expect(panel).toHaveCount(0);
    expect(await textIn(page)).toContain("\n        reg {\n                field {");
  });

  test("a press of Apply counts, also if the wait shows before its release", async ({ page }) => {
    await open(page, UNTIDY);
    await page.keyboard.press("Control+Shift+f");
    const panel = formatPanel(page);
    const apply = panel.getByRole("button", { name: "Apply" });
    await expect(apply).toBeEnabled();
    const formatter = await holdFormatter(page);
    await panel.getByRole("button", { name: "8", exact: true }).click();
    await apply.hover();
    await page.mouse.down();
    await expect(panel).toHaveAttribute("aria-busy", "true");
    await page.mouse.up();
    await expect(apply).toBeDisabled();
    // The present choice again is no new one.
    await panel.getByRole("button", { name: "8", exact: true }).click();
    await expect(apply).toBeDisabled();
    expect(formatter.count()).toBe(1);
    await formatter.release();
    await expect(panel).toHaveCount(0);
    expect(await textIn(page)).toContain("\n        reg {\n                field {");
  });

  test("closing the panel stops the work for the chosen indentation", async ({ page }) => {
    const workers = await countWorkers(page);
    await open(page, UNTIDY);
    const idle = Number(await workers());
    await page.keyboard.press("Control+Shift+f");
    await expect(formatPanel(page)).toBeVisible();
    await expect.poll(workers).toBe(idle);
    const formatter = await holdFormatter(page);
    await formatPanel(page).getByRole("button", { name: "8", exact: true }).click();
    await formatPanel(page).getByRole("button", { name: "Apply" }).click();
    await expect.poll(workers).toBe(idle + 1);
    await page.keyboard.press("Escape");
    await expect(formatPanel(page)).toHaveCount(0);
    await expect.poll(workers).toBe(idle);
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

for (const [name, text] of [
  ["CRLF", UNTIDY.replaceAll("\n", "\r\n")],
  ["CRLF first", UNTIDY.replace("\n", "\r\n")],
  ["LF first", UNTIDY.replaceAll("\n", "\r\n").replace("\r\n", "\n")],
] as const) {
  test(`Format with an open source keeps the text at line ends of ${name}`, async ({
    page,
    browserName,
  }) => {
    test.skip(!canCopy(browserName));
    await open(page, text);
    await page.keyboard.press("Control+e");
    await page.keyboard.press("Control+Shift+f");
    await formatPanel(page).getByRole("button", { name: "Apply" }).click();
    await expect(formatPanel(page)).toHaveCount(0);
    const formatted = await textIn(page);
    expect(formatted).not.toBe(text);
    expect(formatted.replaceAll(/\s/gu, "")).toBe(text.replaceAll(/\s/gu, ""));
    expect(await copyOf(page)).toBe(formatted);
    await editor(page).focus();
    await page.keyboard.press("Control+z");
    await expect.poll(() => textIn(page)).toBe(text);
    expect(await copyOf(page)).toBe(text);
    await editor(page).getByText("CTRL @").click();
    await page.keyboard.press("End");
    await page.keyboard.type(" // typed");
    expect(await textIn(page)).toBe(text.replace("CTRL @ 0x0;", "CTRL @ 0x0; // typed"));
  });
}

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
    await openCommands(page);
    await expect(page.getByRole("option", { name: "Format…" })).toHaveCount(0);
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

  test("gives the addresses of the map, also where another compiler has others", async ({
    page,
  }) => {
    await open(page, "addrmap top { reg one { field {} a; }; one F[3] @ 0x100 += 0x10; one G; };");
    await expect(page.getByRole("button", { name: /^F \[3\]/u })).not.toContainText("≠");
    await expect(registerIn(page, "G")).toContainText("≠");
    await expect(registerIn(page, "G")).toContainText("0124");
    const { bytes } = await exported(page, "Export CSV");
    expect(bytes.toString()).toContain("\r\nG,0x124,a,");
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
