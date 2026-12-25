import { expect } from "@playwright/test";
import { ready, test } from "./fixture.ts";

for (const [found, disk] of [
  ["still has the old text", undefined],
  ["has another text", "other"],
] as const) {
  test(`an interrupted save is forgotten when the file ${found}`, async ({ page }) => {
    await page.evaluate(async () => {
      const document = await rdlit.open(await rdlit.fileOnDisk("stopped.rdl", "base"));
      rdlit.gate.holdFileWrites();
      document.edit([{ from: 0, to: 4, insert: "draft 1" }]);
      void document.save();
      await rdlit.gate.fileStepAt("opening");
    });
    await ready(page);
    const result = await page.evaluate(async (other) => {
      const handle = await rdlit.fileOnDisk("stopped.rdl", other);
      rdlit.gate.watchWork();
      const document = await rdlit.open(handle);
      // The first look at the disk finds out which text the save left.
      await rdlit.gate.untilIdle();
      document.edit([{ from: 0, to: 7, insert: "draft 2" }]);
      await rdlit.writeOutside(handle, "draft 1");
      const { outcome, conflict } = await document.save();
      return { outcome, theirs: conflict?.theirs, disk: await rdlit.textOf(handle) };
    }, disk);
    expect(result).toEqual({ outcome: "Conflict", theirs: "draft 1", disk: "draft 1" });
  });
}

test("a save that finished just before a crash is known afterwards", async ({ page }) => {
  await page.evaluate(async () => {
    const document = await rdlit.open(await rdlit.fileOnDisk("finished.rdl", "base"));
    rdlit.gate.holdFileWrites();
    document.edit([{ from: 0, to: 4, insert: "draft 1" }]);
    void document.save();
    (await rdlit.gate.fileStepAt("opening")).go();
    await rdlit.gate.fileStepAt("closed");
  });
  await ready(page);
  const result = await page.evaluate(async () => {
    const handle = await rdlit.fileOnDisk("finished.rdl");
    const document = await rdlit.open(handle);
    await rdlit.until(document, ({ edited }) => !edited);
    document.insert(7, " more");
    const { outcome } = await document.save();
    return { outcome, disk: await rdlit.textOf(handle) };
  });
  expect(result).toEqual({ outcome: "written", disk: "draft 1 more" });
});

test("a failed save is forgotten", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const handle = await rdlit.fileOnDisk("failed.rdl", "base");
    const document = await rdlit.open(handle);
    document.edit([{ from: 0, to: 4, insert: "draft 1" }]);
    rdlit.gate.failFileWrite();
    const { outcome: failed } = await document.save();
    document.edit([{ from: 0, to: 7, insert: "draft 2" }]);
    await rdlit.writeOutside(handle, "draft 1");
    return { failed, outcome: (await document.save()).outcome, disk: await rdlit.textOf(handle) };
  });
  expect(result).toEqual({ failed: "FileError:denied", outcome: "Conflict", disk: "draft 1" });
});

test("a file that changes during the save is not overwritten", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const handle = await rdlit.fileOnDisk("during.rdl", "base");
    const document = await rdlit.open(handle);
    document.insert(0, "my ");
    rdlit.gate.holdFileWrites();
    const saving = document.save();
    const step = await rdlit.gate.fileStepAt("opening");
    // Another frame does not share the held file writes.
    const frame = await rdlit.openFrame();
    await frame.inside.writeOutside(await frame.inside.fileOnDisk("during.rdl"), "their text");
    step.go();
    const { outcome, conflict } = await saving;
    return { outcome, theirs: conflict?.theirs, disk: await rdlit.textOf(handle) };
  });
  expect(result).toEqual({ outcome: "Conflict", theirs: "their text", disk: "their text" });
});

test("a chosen file that changes during the save is not overwritten", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const document = await rdlit.open(await rdlit.fileOnDisk("own.rdl", "base"));
    document.insert(0, "my ");
    const chosen = await rdlit.fileOnDisk("chosen.rdl", "chosen");
    rdlit.gate.chooseInDialog(chosen);
    rdlit.gate.holdFileWrites();
    const saving = document.save("elsewhere");
    const step = await rdlit.gate.fileStepAt("opening");
    const frame = await rdlit.openFrame();
    await frame.inside.writeOutside(await frame.inside.fileOnDisk("chosen.rdl"), "their text");
    step.go();
    const { outcome } = await saving;
    const { name, edited } = document.view();
    return { outcome, name, edited, disk: await rdlit.textOf(chosen) };
  });
  const kept = { name: "own.rdl", edited: true };
  expect(result).toEqual({ outcome: "FileError:changed", disk: "their text", ...kept });
});

test("edits stay when the file changed while the document was closed", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const handle = await rdlit.fileOnDisk("closed.rdl", "base");
    const first = await rdlit.open(handle);
    first.insert(0, "my ");
    await first.close();
    await rdlit.writeOutside(handle, "their");
    const document = await rdlit.open(handle);
    const { conflict } = await document.save();
    return { text: document.text(), base: document.base(), theirs: conflict?.theirs };
  });
  expect(result).toEqual({ text: "my base", base: "base", theirs: "their" });
});

for (const edited of [false, true]) {
  const what = edited ? "with edits" : "without edits";
  test(`a document ${what} keeps its text when its file is empty`, async ({ page }) => {
    const result = await page.evaluate(async (hasEdits) => {
      const file = await rdlit.fileOnDisk("emptied.rdl", "\uFEFFtext");
      const before = await rdlit.open(file);
      if (hasEdits) before.insert(0, "my ");
      await before.close();
      // A crash right after the save dialog leaves the file like this.
      await rdlit.writeOutside(file, "");
      const document = await rdlit.open(file);
      await rdlit.until(document, (now) => now.edited);
      const view = document.view();
      const { outcome } = await document.save();
      return {
        text: document.text(),
        before: { edited: view.edited, diskChanged: view.conflict !== undefined },
        outcome,
        disk: await rdlit.textOf(file),
      };
    }, edited);
    const text = edited ? "my text" : "text";
    expect(result).toEqual({
      text,
      before: { edited: true, diskChanged: false },
      outcome: "written",
      disk: `\uFEFF${text}`,
    });
  });
}

test("a byte order mark that another program adds or removes stays its way", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const results: string[] = [];
    for (const [before, after] of [
      ["\uFEFFhello", "hello"],
      ["hello", "\uFEFFhello"],
      ["\uFEFFhello", "hello world"],
    ] as const) {
      const handle = await rdlit.fileOnDisk(`${crypto.randomUUID()}.rdl`, before);
      const document = await rdlit.open(handle);
      document.insert(5, " world");
      await rdlit.writeOutside(handle, after);
      const { outcome } = await document.save();
      const { edited } = document.view();
      results.push(`${outcome} ${edited} ${JSON.stringify(await rdlit.textOf(handle))}`);
    }
    return results;
  });
  expect(result).toEqual([
    `written false "hello world"`,
    `written false "\uFEFFhello world"`,
    `written false "hello world"`,
  ]);
});

test("a document takes the file of a closed one, which stays without a file", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const taking = await rdlit.open(await rdlit.fileOnDisk("a.rdl", "A"));
    const file = await rdlit.fileOnDisk("b.rdl", "B");
    const losing = await rdlit.open(file);
    losing.insert(0, "edited ");
    await losing.close();
    rdlit.gate.chooseInDialog(file);
    const { outcome } = await taking.save("elsewhere");
    await taking.close();

    const reopened = await rdlit.open(file);
    const known = (await rdlit.recent()).map(({ id }) => id);
    const lost = await rdlit.open(losing.view().id);
    const { savesTo, canUndo } = lost.view();
    return {
      outcome,
      isTaking: reopened.view().id === taking.view().id,
      isKnown: known.includes(losing.view().id),
      lost: { text: lost.text(), savesTo, canUndo },
      disk: await rdlit.textOf(file),
    };
  });
  expect(result).toEqual({
    outcome: "written",
    isTaking: true,
    isKnown: true,
    lost: { text: "edited B", savesTo: "dialog", canUndo: true },
    disk: "A",
  });
});

for (const access of ["write", "read"]) {
  test(`the file of a document that a tab has open to ${access} is refused`, async ({
    page,
    context,
  }) => {
    const other = await ready(await context.newPage());
    const id = await page.evaluate(async () => {
      globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("b.rdl", "B"));
      return shared.view().id;
    });
    if (access === "read") {
      await other.evaluate(async (known) => {
        globalThis.shared = await rdlit.open(known);
      }, id);
      await page.evaluate(() => shared.close());
    }
    const result = await page.evaluate(async () => {
      const document = await rdlit.open(await rdlit.fileOnDisk("a.rdl", "A"));
      document.insert(0, "my ");
      const file = await rdlit.fileOnDisk("b.rdl");
      rdlit.gate.chooseInDialog(file);
      const { outcome } = await document.save("elsewhere");
      const { name, edited } = document.view();
      return { outcome, name, edited, disk: await rdlit.textOf(file) };
    });
    expect(result).toEqual({ outcome: "InUse", name: "a.rdl", edited: true, disk: "B" });
  });
}

test("the view tells where a save goes", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const onDisk = await rdlit.open(await rdlit.fileOnDisk("disk.rdl", "text"));
    const loose = await rdlit.open(new File(["text"], "loose.rdl"));
    rdlit.gate.chooseInDialog(await rdlit.fileOnDisk("chosen.rdl"));
    const before = [onDisk.view().savesTo, loose.view().savesTo];
    await loose.save();
    const after = loose.view().savesTo;
    Reflect.deleteProperty(globalThis, "showSaveFilePicker");
    const empty = await rdlit.open({ newFile: "new.rdl" });
    return { before, after, withoutDialog: empty.view().savesTo };
  });
  expect(result).toEqual({
    before: ["file", "dialog"],
    after: "file",
    withoutDialog: "download",
  });
});

test("a file that the user chooses after the document closed stays as it is", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const document = await rdlit.open(new File(["mine"], "late.rdl"));
    const chosen = await rdlit.fileOnDisk("chosen.rdl", "theirs");
    const choose = rdlit.gate.holdDialog(chosen);
    const saving = document.save();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await document.close();
    choose();
    return { outcome: (await saving).outcome, disk: await rdlit.textOf(chosen) };
  });
  expect(result).toEqual({ outcome: "ReadOnly", disk: "theirs" });
});

test("closing waits until the file has the new text and storage knows it", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const handle = await rdlit.fileOnDisk("busy.rdl", "base");
    const document = await rdlit.open(handle);
    document.insert(0, "my ");
    rdlit.gate.holdFileWrites();
    const saving = document.save();
    const step = await rdlit.gate.fileStepAt("opening");
    const closing = document.close();
    const later = new Promise((resolve) => setTimeout(resolve, 200, "later"));
    const first = await Promise.race([closing, later]);
    step.go();
    (await rdlit.gate.fileStepAt("closed")).go();
    const { outcome } = await saving;
    await closing;
    const { edited } = document.view();
    const again = await rdlit.open(handle);
    return { first, outcome, edited, base: again.base(), reopened: again.view().edited };
  });
  expect(result).toEqual({
    first: "later",
    outcome: "written",
    edited: false,
    base: "my base",
    reopened: false,
  });
});
