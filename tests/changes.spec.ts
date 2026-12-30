import { rmSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { answerDialogs } from "./base/fixture.ts";
import { Git, scratch } from "./base/git.ts";
import { box, editor, open, registerIn, start, strip, test, textOf, typeFirst } from "./chip.ts";
import { look, openOnDisk, test as onDisk, TEXT } from "./support/disk.ts";
import { chooseHead, dropFrom } from "./support/repository.ts";

function register(name: string, address: number, { sw = "rw", reset = 0, bits = "7:0" } = {}) {
  return `reg {\n    field { sw = ${sw}; hw = r; } A[${bits}] = ${reset};\n    field { sw = rw; hw = r; } B[31:31] = 0;\n  } ${name} @ 0x${address.toString(16)};`;
}

function map(...registers: readonly string[]) {
  return `addrmap top {\n  ${registers.join("\n  ")}\n};\n`;
}

const OLD = map(register("R0", 0), register("R1", 4), register("R2", 8), register("R3", 12));
const NOW = map(
  register("R0", 0, { reset: 1 }),
  register("R1", 4, { sw: "r" }),
  register("R2", 8, { bits: "8:1" }),
  register("R3", 12),
);

/** Replaces the whole text as a user does it. */
async function replaceText(page: Page, text: string) {
  await page.keyboard.press("Control+e");
  await editor(page).click();
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText(text);
  await page.keyboard.press("Control+e");
  await expect(editor(page)).toHaveCount(0);
}

/** A changed register in the list. Its name comes first, and then what changed. */
function change(page: Page, name: string) {
  return page.locator("[id^=change-]").filter({ hasText: name });
}

function changes(page: Page) {
  return page
    .locator("[id^=change-]")
    .evaluateAll((rows) => rows.map((row) => row.getAttribute("aria-label") ?? row.textContent));
}

async function openChanged(page: Page) {
  await open(page, OLD);
  await replaceText(page, NOW);
  await expect(registerIn(page, "R1")).toContainText("◆");
}

test("the keys go through the changes, and each one goes back where it came from", async ({
  page,
}) => {
  await openChanged(page);
  await registerIn(page, "R3").focus();
  await page.keyboard.press("c");
  await expect(change(page, "R1")).toBeVisible();
  expect(await changes(page)).toEqual([
    "R1, breaking, Access A, bits 7:0, rw → r",
    "R2, breaking, Bits A, former bits 0:0, bits 8:1, 7:0 → 8:1",
    "Other changes, 1",
  ]);

  await page.keyboard.press("b");
  await expect(change(page, "R1")).toBeFocused();
  await expect(change(page, "R1")).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("b");
  await expect(change(page, "R2")).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Space");
  await expect(change(page, "R2")).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowDown");
  await expect(change(page, "R0")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(change(page, "R0")).toHaveAttribute("aria-expanded", "true");

  await page.keyboard.press("Escape");
  await expect(change(page, "R0")).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Escape");
  await expect(registerIn(page, "R3")).toBeFocused();

  await page.keyboard.press("c");
  await page.keyboard.press("Home");
  await page.keyboard.press("Enter");
  await expect(box(page, "Register name")).toHaveValue("R1");
});

test("the marks in the map name the change, and B goes to the next breaking one", async ({
  page,
}) => {
  await openChanged(page);
  await expect(registerIn(page, "R0")).toContainText("▲");
  await expect(registerIn(page, "R3")).not.toContainText(/[▲◆]/u);
  await registerIn(page, "R0").focus();
  await expect(strip(page)).toContainText("▲ Reset 0x0 → 0x1");
  await page.keyboard.press("b");
  await expect(box(page, "Register name")).toHaveValue("R1");
  await page.keyboard.press("Escape");
  await page.keyboard.press("b");
  await expect(box(page, "Register name")).toHaveValue("R2");
});

test("a command and a workspace error leave the last change on the overview rail reachable", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const rows = Array.from({ length: 40 }, (_, index) => register(`R${index}`, 4 * index));
  await open(page, map(...rows, register("LAST", 160)));
  const changed = map(...rows, register("LAST", 160, { reset: 1 }));
  await replaceText(page, changed);
  const last = page.getByTitle(/LAST · Reset/u);
  await expect(last).toBeVisible();
  await registerIn(page, "R0").press("Delete");
  await expect(page.getByRole("button", { name: "Delete", exact: true })).toBeFocused();
  await last.hover();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+e");
  await expect(editor(page)).toBeFocused();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("End");
  await page.keyboard.insertText("\n  reg {} EMPTY_REG @ 0x100;");
  await expect(page.getByRole("status").filter({ hasText: "must contain fields" })).toBeVisible();
  await page.keyboard.press("Control+e");
  await expect(editor(page)).toHaveCount(0);
  await last.click();
  await expect(box(page, "Register name")).toHaveValue("LAST");
});

test("a revert is one step of undo, and the last one leaves no change", async ({ page }) => {
  await openChanged(page);
  await page.keyboard.press("c");
  await page.keyboard.press("b");
  await page.keyboard.press("Alt+r");
  await expect(change(page, "R1")).toHaveCount(0);
  await expect(change(page, "R2")).toBeFocused();
  await page.keyboard.press("Control+z");
  await expect(change(page, "R1")).toHaveCount(1);
  await page.keyboard.press("Control+y");
  await expect(change(page, "R1")).toHaveCount(0);

  await page.keyboard.press("Space");
  await page.getByRole("button", { name: "Revert A Bits" }).click();
  await expect(change(page, "R0")).toBeFocused();
  await page.keyboard.press("Space");
  await page.keyboard.press("Alt+r");
  await expect(page.getByText("Last save = chip.rdl")).toBeVisible();
  await page.keyboard.press("Escape");
  expect(await textOf(page)).toBe(OLD);
});

test("a revert tells before the click which others it changes", async ({ page }) => {
  const field = "field { sw = rw; hw = r; }";
  const inline = (reset: number) => `reg { ${field} EN[0:0] = ${reset}; }`;
  const uses = ["P", "Q", "S"].map((name, at) => `r_t ${name} @ ${at * 4};`).join(" ");
  const typed = (reset: number) =>
    `reg r_t { ${field} EN[0:0] = ${reset}; };\n${map(uses, `${inline(reset)} T @ 0x10;`)}`;
  await open(page, typed(1));
  await replaceText(page, typed(0));
  await page.keyboard.press("c");
  await change(page, "P").click();
  await expect(page.getByText("r_t × 3")).toBeVisible();
  await page.getByRole("button", { name: "Revert EN Reset, r_t × 3" }).click();
  await expect(page.locator("[id^=change-]")).toHaveCount(1);
  await expect(change(page, "T")).toBeVisible();
});

test("a revert of a value that a type now shares changes one register only", async ({ page }) => {
  const field = "field { sw = rw; hw = r; }";
  const inline = (name: string, reset: number) => `reg { ${field} EN[0:0] = ${reset}; } ${name};`;
  await open(page, map(inline("TX_CTRL", 1), inline("RX_CTRL", 0)));
  const now = `reg ctrl_t { ${field} EN[0:0]; };\n${map("ctrl_t TX_CTRL;", "ctrl_t RX_CTRL;")}`;
  await replaceText(page, now);
  await page.keyboard.press("c");
  await change(page, "TX_CTRL").click();
  await page.getByRole("button", { name: "Revert EN Reset", exact: true }).click();
  await expect(change(page, "TX_CTRL")).toHaveCount(0);
  await expect(change(page, "RX_CTRL")).toContainText("0x0 → —");
  await page.keyboard.press("Escape");
  expect(await textOf(page)).toContain("TX_CTRL.EN->reset = 0x1;");
});

test("a revert that is not possible tells why, and changes nothing", async ({ page }) => {
  await open(page, map(register("R0", 0), register("R1", 4)));
  await replaceText(page, map(register("R0", 8), register("NEW", 0), register("R1", 4)));
  await expect(registerIn(page, "R0")).toContainText("◆");
  await page.keyboard.press("c");
  await page.keyboard.press("b");
  await page.keyboard.press("Alt+r");
  const status = page.getByRole("status").filter({ hasText: "Revert R0 Address" });
  await expect(status).toContainText("Overlaps NEW");
  await page.keyboard.press("Escape");
  await expect(status).toHaveCount(0);
  await expect(change(page, "R0")).toHaveAttribute("aria-expanded", "true");
});

test("HEAD of a repository stays the base after a new commit, with its new text", async ({
  page,
}) => {
  const disk = scratch("changes");
  const git = Git.init(disk);
  git.commit({ "chip.rdl": OLD });
  await start(page);
  await dropFrom(page, disk, "chip.rdl");
  await registerIn(page, "R0").waitFor();
  await replaceText(page, NOW);
  await page.keyboard.press("c");
  await page.getByRole("button", { name: "Compare with" }).click();
  await chooseHead(page, disk);
  await expect(change(page, "R1")).toBeVisible();

  git.commit({ "chip.rdl": map(register("R0", 0), register("R1", 4, { sw: "r" })) });
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await expect(change(page, "R1")).toHaveCount(0);
  await expect(change(page, "R2")).toContainText("Added");
  rmSync(disk, { recursive: true });
});

function inFolders(one: number, other: number) {
  const type = "property doc_group { type = string[]; component = reg | regfile; };\n";
  const [first, second] = [one, other].map(
    (reset, at) => `regfile { doc_group = '{"Port"}; ${register("CTRL", 0, { reset })} } P${at};`,
  );
  return type + map(first ?? "", second ?? "");
}

function withAccess(sw: string, hw: string) {
  return map(`reg { field { sw = ${sw}; hw = ${hw}; } busy[0:0]; } R @ 0;`);
}

test("the branches and the tags stay if the likely one has no such file", async ({ page }) => {
  const disk = scratch("versions");
  const git = Git.init(disk);
  git.commit({ "other.rdl": OLD });
  git.run("branch", "empty");
  git.run("tag", "v9");
  git.commit({ "chip.rdl": OLD });
  git.run("tag", "v1");
  await start(page);
  await dropFrom(page, disk, "chip.rdl");
  await registerIn(page, "R0").waitFor();
  await page.keyboard.press("c");
  await page.getByRole("button", { name: "Compare with" }).click();
  await chooseHead(page, disk);
  await page.getByRole("button", { name: "Compare with" }).click();
  await expect(page.getByRole("button", { name: "Tag v1" })).toBeVisible();
  await page.getByRole("button", { name: "Other Tag" }).click();
  await expect(page.getByRole("button", { name: "v9" })).toBeVisible();
  await page.getByRole("button", { name: "Branch —" }).click();
  await page.getByRole("button", { name: "empty" }).click();
  await expect(page.getByRole("status").filter({ hasText: "empty" })).toBeVisible();
  rmSync(disk, { recursive: true });
});

test("the list offers HEAD without a text only if the browser has to ask for the folder", async ({
  page,
}) => {
  const disk = scratch("permission");
  const git = Git.init(disk);
  git.commit({ "other.rdl": OLD });
  git.run("branch", "empty");
  await writeFile(join(disk, "chip.rdl"), OLD);
  await start(page);
  await dropFrom(page, disk, "chip.rdl");
  await registerIn(page, "R0").waitFor();
  await page.keyboard.press("c");
  await page.getByRole("button", { name: "Compare with" }).click();
  const stop = await answerDialogs(page, disk);
  await page.getByRole("button", { name: "HEAD Folder…" }).click();
  await expect(page.getByText("File not in version")).toBeVisible();
  await stop();

  const versions = page.getByRole("toolbar", { name: "Compare with" });
  await page.getByRole("button", { name: "Versions" }).click();
  await expect(versions.getByRole("button", { name: "Branch —" })).toBeVisible();
  await expect(versions.getByRole("button", { name: /^HEAD/u })).toHaveCount(0);

  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    FileSystemHandle.prototype.queryPermission = () => Promise.resolve("prompt");
  });
  await page.getByRole("button", { name: "Compare with" }).click();
  await expect(versions.getByRole("button", { name: "HEAD Allow…" })).toBeVisible();
  rmSync(disk, { recursive: true });
});

test("two changed registers with one name in two folders each open", async ({ page }) => {
  await open(page, inFolders(0, 0));
  await replaceText(page, inFolders(1, 2));
  await page.keyboard.press("c");
  for (const [name, now] of [
    ["P0.CTRL", "0x1"],
    ["P1.CTRL", "0x2"],
  ] as const) {
    await change(page, name).click();
    await expect(change(page, name)).toHaveAttribute("aria-expanded", "true");
    await expect(page.locator(".details")).toContainText(now);
  }
});

/** Whether the page shows these letters of the details, so that nothing around them cuts them off. */
function isShown(page: Page, letters: string) {
  return page.locator(".details").evaluate((details, wanted) => {
    const texts = document.createTreeWalker(details, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const at = texts.currentNode.textContent?.indexOf(wanted) ?? -1;
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(texts.currentNode, at);
      range.setEnd(texts.currentNode, at + wanted.length);
      const { left, right } = range.getBoundingClientRect();
      const around: Element[] = [];
      for (let one = texts.currentNode.parentElement; one; one = one.parentElement)
        around.push(one);
      return around.every((one) => {
        const edges = one.getBoundingClientRect();
        const cuts =
          one === document.documentElement || getComputedStyle(one).overflowX !== "visible";
        return !cuts || (edges.left <= left && right <= edges.right);
      });
    }
    return false;
  }, letters);
}

for (const width of [390, 1440]) {
  test(`at ${width} px, the number of what else changes is in view, and its names on hover`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    const type = "very_long_shared_channel_control_t";
    const typed = (reset: number) =>
      `reg ${type} { field { sw = rw; hw = r; } A[8] = ${reset}; };\n` +
      map(...[0, 1, 2, 3].map((at) => `${type} C${at} @ ${at * 4};`));
    await open(page, typed(0));
    await replaceText(page, typed(1));
    await page.keyboard.press("c");
    await change(page, "C0").click();
    expect(await isShown(page, "× 4")).toBe(true);
    // A pointer gets the names only if the line does not have all of them.
    const isWhole = await isShown(page, `${type} × 4`);
    await expect(page.getByTitle(`${type} × 4`)).toHaveCount(isWhole ? 0 : 1);
    await expect(page.getByRole("button", { name: `Revert A Reset, ${type} × 4` })).toBeVisible();
  });

  test(`at ${width} px, an address that moves others keeps one line`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    const names = ["ONE", "TWO", "THREE", "FOUR"].map(
      (end) => `VERY_LONG_FOLLOWER_REGISTER_${end}`,
    );
    const placed = (address: string) => {
      const reg = "reg { field { sw = rw; hw = r; } A[8]; }";
      return map(`${reg} ANCHOR @ ${address};`, ...names.map((name) => `${reg} ${name};`));
    };
    await open(page, placed("0x20"));
    await replaceText(page, placed("0x40"));
    await page.keyboard.press("c");
    await change(page, "ANCHOR").click();
    expect(await isShown(page, "2 more")).toBe(true);
    await expect(page.getByTitle(`+ ${names[0]}, ${names[1]}, 2 more`)).toBeVisible();
    const details = page.locator(".details");
    const [old, now] = await Promise.all(
      ["0x0000_0020", "0x0000_0040"].map((text) => details.getByText(text).boundingBox()),
    );
    expect(Math.abs((old?.y ?? 0) - (now?.y ?? 99))).toBeLessThan(4);
  });
}

test("a register of 32 bits that had 64 has its lost field in view", async ({ page }) => {
  const field = "field { sw = rw; hw = r; }";
  await open(page, map(`reg { regwidth = 64; ${field} LO[7:0]; ${field} HI[63:32]; } R @ 0;`));
  await replaceText(page, map(`reg { ${field} LO[7:0]; } R @ 0;`));
  await page.keyboard.press("c");
  const row = change(page, "R");
  const bounds = await row.boundingBox();
  const marks = row.locator("[style*=--from]");
  await expect(marks.first()).toBeVisible();
  for (const mark of await marks.all()) {
    const { x = 0, width = 0 } = (await mark.boundingBox()) ?? {};
    expect(x).toBeGreaterThanOrEqual(bounds?.x ?? 0);
    expect(x + width).toBeLessThanOrEqual((bounds?.x ?? 0) + (bounds?.width ?? 0) + 1);
  }
});

test("both accesses of one field have one name", async ({ page }) => {
  await open(page, withAccess("rw", "r"));
  await replaceText(page, withAccess("r", "rw"));
  await page.keyboard.press("c");
  expect((await changes(page))[0]?.match(/Access busy/gu)).toHaveLength(1);
});

test("the first Escape closes the changes, and the chosen registers stay", async ({ page }) => {
  await openChanged(page);
  await registerIn(page, "R1").focus();
  await page.keyboard.press("Space");
  const chosen = page.getByRole("group", { name: "Command" });
  await expect(chosen).toBeVisible();
  await page.keyboard.press("c");
  await expect(change(page, "R1")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(change(page, "R1")).toHaveCount(0);
  await expect(chosen).toContainText("1");
});

test("the changes take their keys while the map behind them asks something", async ({ page }) => {
  await openChanged(page);
  await registerIn(page, "R1").focus();
  await page.keyboard.press("n");
  await expect(box(page, "New register name")).toBeFocused();
  await page.getByRole("button", { name: "Changes" }).click();
  await page.keyboard.press("b");
  await expect(change(page, "R1")).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(change(page, "R1")).toHaveCount(0);
  await expect(box(page, "New register name")).toBeVisible();
});

test("an older text with an error shows where it is, and compares nothing", async ({ page }) => {
  await openChanged(page);
  await page.keyboard.press("c");
  await page.getByRole("button", { name: "Compare with" }).click();
  await page.getByRole("button", { name: "Paste…" }).click();
  await page.getByRole("textbox", { name: "Previous version" }).fill(OLD.replace("0x0;", "0x0"));
  await page.getByRole("button", { name: "Compare", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Missing ;" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Compare with" })).toContainText("Last save");
});

test("a paste of a long older text does not stop the page, and its error comes into view", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openChanged(page);
  await page.keyboard.press("c");
  await page.getByRole("button", { name: "Compare with" }).click();
  await page.getByRole("button", { name: "Paste…" }).click();
  const older = page.getByRole("textbox", { name: "Previous version" });
  await expect(older).toBeFocused();
  await expect(page.getByRole("button", { name: "Compare", exact: true })).toBeDisabled();

  const long = map(
    `// ${"long ".repeat(200)}`,
    ...Array.from({ length: 5000 }, (_, i) => register(`R${i}`, i * 4)),
  );
  const broken = long.replace("} R2500 @ 0x2710;", "} R2500 @ 0x2710");
  await page.evaluate((text) => navigator.clipboard.writeText(text), broken);
  const longest = page.evaluate(async () => {
    const root = document.activeElement?.shadowRoot;
    const isEmpty = () => (root?.querySelectorAll(".cm-line").length ?? 0) < 2;
    let [last, most] = [performance.now(), 0];
    for (let after = 0; after < 5; after += isEmpty() ? 0 : 1) {
      const now = await new Promise(requestAnimationFrame);
      [last, most] = [now, Math.max(most, now - last)];
    }
    return most;
  });
  await page.keyboard.press("Control+v");
  expect(await longest).toBeLessThan(500);

  const compare = page.getByRole("button", { name: "Compare", exact: true });
  await expect(compare).toBeInViewport({ ratio: 1 });
  await compare.click();
  await page.getByRole("button", { name: "View source" }).click();
  await expect(older.getByText("} R2500 @ 0x2710")).toBeInViewport();
  await expect(older).toHaveAttribute("aria-readonly", "true");
  const mark = await older
    .locator(".at-end")
    .evaluate((line) => getComputedStyle(line, "::after").backgroundColor);
  expect(mark).not.toBe("rgba(0, 0, 0, 0)");
  await page.keyboard.press("x");
  await expect(older).not.toContainText("x} R2500");
});

onDisk(
  "the file and the changes each have their strip, and Escape closes the newest view",
  async ({ page, disk }) => {
    const path = join(disk, "chip.rdl");
    await openOnDisk(page, path);
    await typeFirst(page, "// mine\n");
    await writeFile(path, TEXT.replaceAll("= 0x", "= 0x1"));
    await look(page);
    const fileStrip = page.getByRole("status").filter({ hasText: "Changed on disk" });
    await expect(fileStrip).toBeVisible();
    await page.getByRole("button", { name: "Changes" }).click();
    await expect(page.getByText("Last save = chip.rdl")).toBeVisible();
    await page.getByRole("button", { name: "Compare with" }).click();
    const close = page.getByRole("button", { name: "Close Esc" });
    const [own, other] = [await close.boundingBox(), await fileStrip.boundingBox()];
    expect((own?.y ?? 0) + (own?.height ?? 0)).toBeLessThan(other?.y ?? 0);
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "Compare", exact: true }).click();
    const panel = page.getByRole("region", { name: "Compare chip.rdl" });
    await expect(panel).toContainText("10 differences");
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await expect(page.getByText("Last save = chip.rdl")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(registerIn(page, "DMA0_CTRL")).toBeVisible();
  },
);
