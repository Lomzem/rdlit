import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import {
  chip,
  choose,
  dropFile,
  editor,
  expectAboveStrips,
  expectNoStrip,
  expectStrip,
  fileIn,
  open,
  openRecent,
  registerIn,
  showRecent,
  start,
  typeFirst,
  untilStored,
} from "./chip.ts";

async function type(page: Page, text: string) {
  await typeFirst(page, text);
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl, unsaved");
}

test("unsaved work stays in the list, and only a question removes it", async ({ page }) => {
  await open(page, chip(3));
  await type(page, "// mine\n");
  await showRecent(page);
  const file = page.getByRole("button", { name: "chip.rdl, unsaved, 3 registers" });
  await expect(file).toBeVisible();
  const remove = page.getByRole("button", { name: "Remove chip.rdl" });
  await remove.click();
  await expectStrip(page, "chip.rdl · Unsaved edits", ["Discard", "Cancel"]);
  await expect(page.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expectNoStrip(page);
  await file.click();
  await expect(editor(page).or(page.locator("[data-node]").first())).toBeVisible();
  await expectNoStrip(page);
  await page.keyboard.press("Control+e");
  await expect(editor(page)).toContainText("// mine");

  await showRecent(page);
  await remove.click();
  await page.getByRole("button", { name: "Discard" }).click();
  await expect(file).toHaveCount(0);
  await dropFile(page, chip(3));
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
});

test("Recent reopens a file after reload when read and write fields share bits", async ({
  page,
}) => {
  await open(
    page,
    `addrmap chip {
      reg {
        field { sw = r; hw = w; } status_ok[7:4] = 0;
        field { sw = w; hw = r; } clear_mask[7:4] = 0;
      } STATUS @ 0x0;
    };`,
  );
  await showRecent(page);
  const file = page.getByRole("button", { name: "chip.rdl, 1 register" });
  await expect(file).toBeVisible();
  await page.reload();
  await file.click();
  await expect(registerIn(page, "STATUS")).toBeVisible();
});

test("a file without edits leaves the list at once, but not while a tab has it", async ({
  page,
  context,
}) => {
  await open(page, chip(3));
  const other = await context.newPage();
  await start(other);
  const remove = other.getByRole("button", { name: "Remove chip.rdl" });
  await remove.click();
  await expectStrip(other, "chip.rdl · Open in another tab", ["×"]);
  await showRecent(page);
  await remove.click();
  await expect(remove).toHaveCount(0);
});

test("a new file that never had a text leaves nothing in the list", async ({ page }) => {
  await start(page);
  await page.getByRole("button", { name: "New" }).click();
  await expect(page.getByRole("button", { name: "+ Register", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Close file" }).click();
  await expect(page.getByRole("button", { name: "Paste…" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Recent files" })).toHaveCount(0);
});

test("a dropped file shows the edits that it had, and the user can give them up", async ({
  page,
}) => {
  await open(page, chip(3));
  await type(page, "// mine\n");
  await showRecent(page);
  const again = async () => {
    await dropFile(page, chip(3));
    await expectStrip(page, /Recovered · chip\.rdl\s+\d\d:\d\d/u, ["Keep", "Compare", "Discard"]);
  };
  await again();
  await page.getByRole("button", { name: "Keep" }).press("Enter");
  await expectNoStrip(page);
  await expect(page.locator("main")).toBeFocused();
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl, unsaved");
  await showRecent(page);
  await again();
  await page.getByRole("button", { name: "Discard" }).click();
  await expectNoStrip(page);
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl, unsaved");
});

test("a reload shows no recovery, but a crash does", async ({ page }) => {
  await page.addInitScript(() => {
    // A page that crashes gets no such event.
    addEventListener("pagehide", (event) => {
      if ("crashes" in globalThis) event.stopImmediatePropagation();
    });
  });
  await open(page, chip(3));
  await type(page, "// mine\n");
  await untilStored(page);
  await page.reload();
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl, unsaved");
  await expectNoStrip(page);

  await page.evaluate(() => Object.assign(globalThis, { crashes: true }));
  await page.reload();
  await expectStrip(page, /Recovered/u, ["Keep", "Compare", "Discard"]);
});

test("a tab that reads along says so, refuses typing visibly, and can take over", async ({
  page: writer,
  context,
}) => {
  await open(writer, chip(3));
  await type(writer, "// theirs\n");
  const page = await context.newPage();
  await openRecent(page);
  await expectStrip(page, "Read only · Open in another tab", ["Take over", "Save copy"]);
  await expect(page.getByRole("button", { name: /^(?:Save|Download)$/u })).toBeDisabled();
  await page.keyboard.press("Control+e");
  await expect(editor(page)).toHaveAttribute("aria-readonly", "true");
  const flashes = () => page.locator(".strip .flash").count();
  expect(await flashes()).toBe(0);
  await page.keyboard.type("x");
  await expect.poll(flashes).toBe(1);
  await expect(editor(page)).not.toContainText("x//");

  await writer.keyboard.type("// last words\n");
  await page.getByRole("button", { name: "Take over" }).click();
  await expectNoStrip(page);
  await expect(editor(page)).toHaveAttribute("aria-readonly", "false");
  await expect(editor(page)).toContainText("// last words");
  await expectStrip(writer, "Read only · Open in another tab", ["Take over", "Save copy"]);
  await expect(editor(writer)).toHaveAttribute("aria-readonly", "true");
  await editor(page).focus();
  await page.keyboard.type("// mine\n");
  await expect(editor(writer)).toContainText("// mine");
});

test("a tab that reads along opens another file without a question", async ({
  page: writer,
  context,
}) => {
  await open(writer, chip(3));
  await type(writer, "// theirs\n");
  const page = await context.newPage();
  await openRecent(page);
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl, unsaved");
  const asked: string[] = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.message());
    void dialog.accept();
  });
  await choose(page, "New");
  await expect(fileIn(page)).toHaveAccessibleName("new.rdl");
  expect(asked).toEqual([]);
  await untilStored(writer);
  await writer.reload();
  await writer.locator("[data-node]").first().waitFor();
  await writer.keyboard.press("Control+e");
  await expect(editor(writer)).toContainText("// theirs");
  await expect(editor(writer)).toHaveAttribute("aria-readonly", "false");
});

test("after a reload, a tab goes on with the edits that its file turned out to have", async ({
  page: first,
  context,
}) => {
  await open(first, chip(3));
  await type(first, "// mine\n");
  await untilStored(first);
  await first.close();
  const page = await context.newPage();
  await page.addInitScript(() => {
    const works = indexedDB;
    const refuses = {
      open: () => {
        throw new DOMException("", "UnknownError");
      },
    };
    Object.defineProperty(globalThis, "indexedDB", {
      get: () => (sessionStorage.getItem("storage") === "works" ? works : refuses),
    });
  });
  await open(page, chip(3));
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
  await page.evaluate(() => sessionStorage.setItem("storage", "works"));
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl, unsaved");
  await page.reload();
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl, unsaved");
  await page.keyboard.press("Control+e");
  await expect(editor(page)).toContainText("// mine");
});

test("the browser storage does not work, and the edits exist only here", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(globalThis, "indexedDB", {
      get: () => ({
        open: () => {
          throw new DOMException("", "UnknownError");
        },
      }),
    });
  });
  await open(page, chip(3));
  await expectNoStrip(page);
  await type(page, "// mine\n");
  await expectStrip(page, "Browser storage unavailable", ["Save copy"]);
  const asked = page.waitForEvent("dialog");
  const leaving = page.getByRole("button", { name: "Close file" }).click();
  const dialog = await asked;
  expect(dialog.message()).toBe("Discard edits?");
  await dialog.dismiss();
  await leaving;
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl, unsaved");
});

test("without the file API, a download is no save until the user opens it", async ({ page }) => {
  await page.addInitScript(() => {
    Reflect.deleteProperty(globalThis, "showSaveFilePicker");
  });
  await open(page, chip(3));
  await type(page, "// mine\n");
  const button = page.getByRole("button", { name: "Download" });
  await expect(button).toHaveAttribute("aria-keyshortcuts", "Control+S");
  const downloading = page.waitForEvent("download");
  await page.keyboard.press("Control+s");
  const download = await downloading;
  expect(download.suggestedFilename()).toBe("chip.rdl");
  const content = await readFile(await download.path(), "utf8");
  expect(content).toBe(`// mine\n${chip(3)}`);
  await expect(button).toBeEnabled();
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl, unsaved");
  await dropFile(page, content);
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl");
  await fileIn(page).click();
  await expect(page.getByRole("menuitem", { name: "Commands" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Save as…" })).toHaveCount(0);
});

test("a file that the browser cannot read leaves the page as it is", async ({ page }) => {
  await start(page);
  await dropFile(page, Buffer.from([0xff, 0xfe, 0x00]), "bytes.rdl");
  await expectStrip(page, "bytes.rdl · Not UTF-8", ["×"]);
  await dropFile(page, chip(3));
  await page.locator("[data-node]").first().waitFor();
  await type(page, "// mine\n");
  await dropFile(page, Buffer.from([0xff, 0xfe, 0x00]), "bytes.rdl");
  await expectStrip(page, "bytes.rdl · Not UTF-8", ["×"]);
  await editor(page).press("Escape");
  await page.keyboard.press("Escape");
  await expectNoStrip(page);
  await expect(fileIn(page)).toHaveAccessibleName("chip.rdl, unsaved");
});

test("an error on the start page can be closed, also when its name reads like an error", async ({
  page,
}) => {
  await start(page);
  const drop = () => dropFile(page, Buffer.from([0xff, 0xfe, 0x00]), "Not UTF-8");
  await drop();
  await expectStrip(page, "Not UTF-8 · Not UTF-8", ["×"]);
  await page.keyboard.press("Escape");
  await expectNoStrip(page);
  await drop();
  await page.getByRole("button", { name: "Close" }).click();
  await expectNoStrip(page);
});

test("the focus stays on the page after the question about a file", async ({ page }) => {
  await open(page, chip(3));
  await type(page, "// mine\n");
  await showRecent(page);
  for (const key of ["Escape", "Enter"]) {
    await page.getByRole("button", { name: "Remove chip.rdl" }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Cancel" })).toBeFocused();
    await page.keyboard.press(key);
    await expectNoStrip(page);
    await expect(page.locator("main")).toBeFocused();
  }
});

test("a stored document that does not open says what is wrong with the storage", async ({
  page,
}) => {
  await open(page, chip(3));
  await showRecent(page);
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        const opening = indexedDB.open("rdlit");
        opening.addEventListener("success", () => {
          const rows = opening.result
            .transaction("snapshots", "readwrite")
            .objectStore("snapshots");
          rows.clear().addEventListener("success", resolve);
        });
      }),
  );
  await page.getByRole("button", { name: /^chip\.rdl/u }).click();
  await expectStrip(page, "chip.rdl · Browser storage damaged", ["×"]);
});

test("two new files have two names", async ({ page }) => {
  await start(page);
  for (const text of ["// one", "// two"]) {
    await page.getByRole("button", { name: "New", exact: true }).click();
    await page.getByRole("button", { name: "Full source", pressed: false }).click();
    await expect(editor(page)).toBeFocused();
    await page.keyboard.type(text);
    await showRecent(page);
  }
  await expect(page.locator(".file .name")).toHaveText(["new-2.rdl", "new.rdl"]);
});

test("Compare of recovered edits ends when another tab takes over", async ({
  page: first,
  context,
}) => {
  await open(first, chip(3));
  await type(first, "// mine\n");
  await untilStored(first);
  await first.close();
  const page = await context.newPage();
  await start(page);
  await dropFile(page, chip(3));
  await page.getByRole("button", { name: "Compare" }).click();
  const panel = page.getByRole("region", { name: "Compare chip.rdl" });
  await expect(panel).toBeVisible();
  const other = await context.newPage();
  await openRecent(other);
  await other.getByRole("button", { name: "Take over" }).click();
  await expect(panel).toHaveCount(0);
  await expectStrip(page, "Read only · Open in another tab", ["Take over", "Save copy"]);
});

/** Repeats the stored document with other days, which would take a user years. */
async function repeatDocument(times: number) {
  const opening = indexedDB.open("rdlit");
  await new Promise((resolve) => opening.addEventListener("success", resolve));
  const change = opening.result.transaction("documents", "readwrite");
  const rows = change.objectStore("documents");
  const reading: IDBRequest<unknown[]> = rows.getAll();
  await new Promise((resolve) => reading.addEventListener("success", resolve));
  const [row] = reading.result;
  const id = String(Reflect.get(Object(row), "id"));
  const opened = Number(Reflect.get(Object(row), "opened"));
  const picture = localStorage.getItem(`thumbnail:${id}`) ?? "";
  for (let at = 1; at <= times; at += 1) {
    localStorage.setItem(`thumbnail:copy-${at}`, picture);
    const day = opened - at * 86_400_000;
    rows.put({ ...Object(row), id: `copy-${at}`, opened: day });
  }
  await new Promise((resolve) => change.addEventListener("complete", resolve));
}

test("the list has only what is in view, and tells files with one name apart by their time", async ({
  page,
}) => {
  await open(page, chip(3));
  await showRecent(page);
  await page.evaluate(repeatDocument, 200);
  await page.reload();
  const files = page.getByRole("listitem");
  await expect(files.first()).toHaveAttribute("aria-setsize", "201");
  expect(await files.count()).toBeLessThan(30);
  const names = await files
    .locator(".file")
    .evaluateAll((all) => all.map((file) => file.getAttribute("aria-label")));
  expect(new Set(names).size).toBe(names.length);
  await page
    .getByRole("list")
    .locator("..")
    .evaluate((list) => list.scrollTo(0, 1e6));
  await expect(files.last()).toHaveAttribute("aria-posinset", "201");

  const toEnd = () => files.last().evaluate((file) => file.scrollIntoView({ block: "end" }));
  await files.last().getByRole("button", { name: "Remove chip.rdl" }).focus();
  await dropFile(page, Buffer.from([0xff, 0xfe, 0x00]), "photo.png");
  await expectStrip(page, "photo.png · Not UTF-8", ["×"]);
  await toEnd();
  await expectAboveStrips(page, files.last());
});
