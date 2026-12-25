import { expect } from "@playwright/test";
import { ready, test } from "./fixture.ts";

test("a look at the file finds a text that the document does not know", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const handle = await rdlit.fileOnDisk("look.rdl", "base");
    const document = await rdlit.open(handle);
    document.insert(0, "my ");
    await rdlit.writeOutside(handle, "theirs");
    document.look();
    await rdlit.until(document, ({ conflict }) => conflict !== undefined);
    const { conflict, edited } = document.view();
    const { lastModified } = await handle.getFile();
    const isTimeOfFile = conflict?.modified.getTime() === lastModified;
    return { theirs: conflict?.theirs, isTimeOfFile, edited, text: document.text() };
  });
  expect(result).toEqual({ theirs: "theirs", isTimeOfFile: true, edited: true, text: "my base" });
});

test("a file that already has the text of the document leaves no edits", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const handle = await rdlit.fileOnDisk("same.rdl", "base");
    const document = await rdlit.open(handle);
    document.insert(0, "my ");
    await rdlit.writeOutside(handle, "my base");
    document.look();
    await rdlit.until(document, ({ edited }) => !edited);
    const { conflict } = document.view();
    return { conflict, text: document.text(), base: document.base() };
  });
  expect(result).toEqual({ conflict: undefined, text: "my base", base: "my base" });
});

test("the version of the disk is one step that undo takes back", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const handle = await rdlit.fileOnDisk("reload.rdl", "base");
    const document = await rdlit.open(handle);
    document.insert(0, "my ");
    await rdlit.writeOutside(handle, "theirs");
    const { conflict } = await document.save();
    const all = [{ from: 0, to: "my base".length, insert: "theirs" }];
    const outcome = await document.resolve(all, conflict);
    const now = () => {
      const { edited, conflict: left } = document.view();
      return { text: document.text(), edited, hasConflict: left !== undefined };
    };
    const reloaded = now();
    document.undo();
    const undone = now();
    const saved = await document.save();
    return { outcome, reloaded, undone, saved: saved.outcome, disk: await rdlit.textOf(handle) };
  });
  expect(result).toEqual({
    outcome: "ok",
    reloaded: { text: "theirs", edited: false, hasConflict: false },
    undone: { text: "my base", edited: true, hasConflict: false },
    saved: "written",
    disk: "my base",
  });
});

test("a text with parts of both versions is an edit of the version on disk", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const handle = await rdlit.fileOnDisk("both.rdl", "one two");
    const document = await rdlit.open(handle);
    document.insert(0, "my ");
    await rdlit.writeOutside(handle, "one 2");
    const { conflict } = await document.save();
    await document.resolve([{ from: 7, to: 10, insert: "2" }], conflict);
    const { edited } = document.view();
    const base = document.base();
    const { outcome } = await document.save();
    return { edited, base, outcome, disk: await rdlit.textOf(handle) };
  });
  expect(result).toEqual({ edited: true, base: "one 2", outcome: "written", disk: "my one 2" });
});

test("a choice does not cover a version that the disk got later", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const handle = await rdlit.fileOnDisk("later.rdl", "base");
    const document = await rdlit.open(handle);
    document.insert(0, "my ");
    await rdlit.writeOutside(handle, "theirs");
    const { conflict } = await document.save();
    await rdlit.writeOutside(handle, "newer");
    document.look();
    await rdlit.until(document, (view) => view.conflict?.theirs === "newer");
    await document.resolve([], conflict);
    const shown = document.view().conflict?.theirs;
    const { outcome } = await document.save();
    return { shown, outcome, disk: await rdlit.textOf(handle) };
  });
  expect(result).toEqual({ shown: "newer", outcome: "Conflict", disk: "newer" });
});

test("a document without edits again after the user gives them up", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const document = await rdlit.open(await rdlit.fileOnDisk("discard.rdl", "base"));
    document.insert(0, "my ");
    await document.resolve([{ from: 0, to: 3, insert: "" }]);
    const given = { text: document.text(), edited: document.view().edited };
    document.undo();
    return { given, text: document.text(), edited: document.view().edited };
  });
  expect(result).toEqual({
    given: { text: "base", edited: false },
    text: "my base",
    edited: true,
  });
});

test("a copy leaves the document, its file and its edits as they are", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const handle = await rdlit.fileOnDisk("own.rdl", "\uFEFFbase");
    const document = await rdlit.open(handle);
    document.insert(0, "my ");
    const copy = await rdlit.fileOnDisk("copy.rdl");
    rdlit.gate.chooseInDialog(copy);
    const outcome = await document.saveCopy();
    const { name, edited } = document.view();
    const disk = [await rdlit.textOf(handle), await rdlit.textOf(copy)];
    return { outcome, name, edited, disk };
  });
  expect(result).toEqual({
    outcome: "copied",
    name: "own.rdl",
    edited: true,
    disk: ["\uFEFFbase", "\uFEFFmy base"],
  });
});

test("a copy over the own file saves the edits", async ({ page }) => {
  const edited = await page.evaluate(async () => {
    const handle = await rdlit.fileOnDisk("itself.rdl", "base");
    const document = await rdlit.open(handle);
    document.insert(0, "my ");
    rdlit.gate.chooseInDialog(handle);
    await document.saveCopy();
    await rdlit.until(document, (view) => !view.edited);
    return document.view().edited;
  });
  expect(edited).toBe(false);
});

test("a tab that reads along can save a copy, but resolves nothing", async ({ page, context }) => {
  const id = await page.evaluate(async () => {
    globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("read.rdl", "base"));
    shared.insert(0, "my ");
    await shared.flush();
    return shared.view().id;
  });
  const other = await ready(await context.newPage());
  const result = await other.evaluate(async (known) => {
    const document = await rdlit.open(known);
    const copy = await rdlit.fileOnDisk("read-copy.rdl");
    rdlit.gate.chooseInDialog(copy);
    const outcome = await document.saveCopy();
    return { outcome, disk: await rdlit.textOf(copy), resolved: await document.resolve([]) };
  }, id);
  expect(result).toEqual({ outcome: "copied", disk: "my base", resolved: "ReadOnly" });
});

test("the list tells which documents have edits, and a document when", async ({ page }) => {
  const before = Date.now();
  const lists = await page.evaluate(async () => {
    const document = await rdlit.open(await rdlit.fileOnDisk("edits.rdl", "base"));
    const unsavedOnes = async () => {
      await document.flush();
      return (await rdlit.recent()).filter(({ edited }) => edited).map(({ name }) => name);
    };
    const opened = { list: await unsavedOnes(), changed: document.view().changed };
    document.insert(0, "my ");
    const typed = await unsavedOnes();
    await document.save();
    return { opened, typed, saved: await unsavedOnes() };
  });
  expect(lists).toEqual({
    opened: { list: [], changed: undefined },
    typed: ["edits.rdl"],
    saved: [],
  });
  await ready(page);
  const changed = await page.evaluate(async () => {
    const document = await rdlit.open(await rdlit.fileOnDisk("edits.rdl"));
    return document.view().changed?.getTime();
  });
  expect(changed).toBeGreaterThanOrEqual(before);
  expect(changed).toBeLessThanOrEqual(Date.now());
});
