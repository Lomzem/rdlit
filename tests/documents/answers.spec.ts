import { expect, type Page } from "@playwright/test";
import { ready, test } from "./fixture.ts";

/** Opens a document to write in `page` and to read in the returned page. */
async function openInTwoTabs(page: Page) {
  const reader = await ready(await page.context().newPage());
  const id = await page.evaluate(async () => {
    globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("both.rdl", "disk"));
    return shared.view().id;
  });
  await reader.evaluate(async (known) => {
    globalThis.shared = await rdlit.open(known);
  }, id);
  return { reader, id };
}

for (const end of ["is refused", "ends with a close"]) {
  test(`a take-over during a hand-over that ${end} leaves no lock`, async ({ page }) => {
    const { reader, id } = await openInTwoTabs(page);
    await page.evaluate(async () => {
      rdlit.gate.holdTransactions();
      shared.insert(0, "last ");
      await rdlit.gate.nextTransaction();
    });
    const theirs = reader.evaluate(() => shared.takeOver());
    await expect.poll(() => page.evaluate(() => shared.view().access)).toBe("read");
    const mine = await page.evaluate(async (closes) => {
      const taking = shared.takeOver();
      await new Promise((resolve) => setTimeout(resolve, 100));
      const closing = closes && shared.close();
      if (!closes) await rdlit.refuseHandOver();
      rdlit.gate.commitAll();
      await closing;
      return taking;
    }, end === "ends with a close");
    expect([mine, await theirs]).toEqual(
      end === "is refused" ? ["ok", "TakeOverRefused:quota"] : ["TakeOverRefused:closed", "ok"],
    );
    await reader.evaluate(() => shared.close());
    await page.evaluate(() => shared.close());
    const again = await reader.evaluate(async (known) => {
      const isFree = !(await rdlit.gate.hasWriter(known));
      return { isFree, access: (await rdlit.open(known)).view().access };
    }, id);
    expect(again).toEqual({ isFree: true, access: "write" });
  });
}

test("a take-over during a hand-over does not wait for a save", async ({ page }) => {
  const { reader } = await openInTwoTabs(page);
  await page.evaluate(async () => {
    rdlit.gate.holdTransactions();
    rdlit.gate.holdFileWrites();
    const question = rdlit.gate.holdPermission();
    shared.insert(0, "last ");
    await rdlit.gate.nextTransaction();
    globalThis.saving = shared.save();
    globalThis.answer = question.release;
  });
  const theirs = reader.evaluate(() => shared.takeOver());
  await expect.poll(() => page.evaluate(() => shared.view().access)).toBe("read");
  const result = await page.evaluate(async () => {
    // The save is the next one in the lane, before the question for the lock.
    answer();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const taking = shared.takeOver();
    await rdlit.refuseHandOver();
    rdlit.gate.commitAll();
    const step = await rdlit.gate.fileStepAt("opening");
    const taken = await rdlit.soon(taking);
    step.go();
    (await rdlit.gate.fileStepAt("closed")).go();
    return { taken, outcome: (await saving).outcome };
  });
  expect(result).toEqual({ taken: "ok", outcome: "written" });
  expect(await theirs).toBe("TakeOverRefused:quota");
});

test("a document that closes while it takes over does not write", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const first = await rdlit.open(new File(["text"], "closes.rdl"));
    const { id } = first.view();
    const second = await rdlit.open(id);
    await first.close();
    let closing: Promise<void> | undefined;
    let written = 0;
    // The first update comes while the take-over reads the document again.
    second.subscribe(({ view }) => {
      closing ??= second.close();
      if (view.access === "write") written += 1;
    });
    const taken = await second.takeOver();
    await closing;
    return { taken, written, isWritten: await rdlit.gate.hasWriter(id) };
  });
  expect(result).toEqual({ taken: "TakeOverRefused:closed", written: 0, isWritten: false });
});

test("a document that storage lost while it opened is stored again", async ({ page }) => {
  const id = await page.evaluate(async () => {
    const before = await rdlit.open(new File(["text"], "lost.rdl"));
    before.insert(0, "my ");
    await before.close();
    return before.view().id;
  });
  await page.evaluate(async (known) => {
    rdlit.gate.loseDocumentBeforeStore(known);
    globalThis.shared = await rdlit.open(known);
    const seen = [shared.view().storedRevision];
    shared.subscribe(({ view }) => seen.push(view.storedRevision));
    globalThis.shown = () => seen.join(" ");
  }, id);
  await expect
    .poll(() => page.evaluate(() => rdlit.gate.storedRow(shared.view().id)))
    .toMatchObject({ revision: 1 });
  await expect.poll(() => page.evaluate(() => shared.view().storage.state)).toBe("saved");
  // Until then, no edit counts as stored.
  expect(await page.evaluate(() => shown())).toMatch(/0.* 1$/u);
});

test("a storage that goes away before the document is open counts as lost", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const before = await rdlit.open(new File(["text"], "gone.rdl"));
    before.insert(0, "my ");
    await before.close();
    rdlit.gate.deleteStorageAfterRead();
    const document = await rdlit.open(before.view().id);
    const { storedRevision } = document.view();
    const flushed = await document.flush();
    const { revision } = await rdlit.gate.storedRow(document.view().id);
    return { storedRevision, flushed, revision };
  });
  expect(result).toEqual({ storedRevision: 0, flushed: "ok", revision: 1 });
});

test("a known document opens without its disk, and before its next store", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const before = await rdlit.open(await rdlit.fileOnDisk("dead.rdl", "disk"));
    before.insert(0, "my ");
    await before.close();
    rdlit.gate.stopDisk("dead.rdl");
    rdlit.gate.holdTransactions();
    const opened = await rdlit.soon(rdlit.open(before.view().id), 2000);
    rdlit.gate.commitAll();
    return opened === "late" ? opened : opened.text();
  });
  expect(result).toBe("my disk");
});

test("a disk that never answers holds up no other file and no close", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const dead = await rdlit.fileOnDisk("dead.rdl", "disk");
    const good = await rdlit.fileOnDisk("good.rdl", "");
    const document = await rdlit.open(dead);
    document.insert(0, "my ");
    rdlit.gate.stopDisk("dead.rdl");
    const saving = document.save();
    rdlit.gate.chooseInDialog(good);
    const { outcome } = await document.save("elsewhere");
    const lost = (await saving).outcome;
    const text = await rdlit.textOf(good);
    const again = await rdlit.open(new File(["text"], "dead.rdl"));
    const closed = await rdlit.soon(Promise.all([document.close(), again.close()]));
    return { lost, outcome, text, isClosed: closed !== "late" };
  });
  expect(result).toEqual({
    lost: "FileError:no-answer",
    outcome: "written",
    text: "my disk",
    isClosed: true,
  });
});

test("a save without an answer is known when the disk answers again", async ({ page }) => {
  await page.clock.install();
  await page.evaluate(async () => {
    const file = await rdlit.fileOnDisk("slow.rdl", "disk");
    globalThis.shared = await rdlit.open(file);
    shared.insert(0, "my ");
    rdlit.gate.holdFileWrites();
    globalThis.saving = shared.save();
    (await rdlit.gate.fileStepAt("opening")).go();
    await rdlit.gate.fileStepAt("closed");
  });
  await page.clock.fastForward(31_000);
  const result = await page.evaluate(async () => {
    const { outcome } = await saving;
    shared.insert(0, "more ");
    const next = shared.save();
    (await rdlit.gate.fileStepAt("opening")).go();
    (await rdlit.gate.fileStepAt("closed")).go();
    const again = (await next).outcome;
    return { outcome, again, text: await rdlit.textOf(await rdlit.fileOnDisk("slow.rdl")) };
  });
  expect(result).toEqual({
    outcome: "FileError:no-answer",
    again: "written",
    text: "more my disk",
  });
});

test("a slow drive has the time that a large file needs", async ({ page }) => {
  await page.clock.install();
  await page.evaluate(async () => {
    const handle = await rdlit.fileOnDisk("large.rdl", "x".repeat(1024 * 1024));
    rdlit.gate.slowDisk(2000);
    globalThis.running = [rdlit.open(handle).then((opened) => (globalThis.shared = opened))];
  });
  const isOpen = () => page.evaluate(() => "shared" in globalThis);
  let seconds = 0;
  while (!(await isOpen()) && seconds < 30) {
    await page.clock.fastForward(1000);
    seconds += 1;
  }
  // Opening reads the file twice at most, and no part of it takes 5 seconds.
  expect(seconds).toBeGreaterThan(5);
  expect(seconds).toBeLessThan(30);
  expect(await page.evaluate(() => shared.text().length)).toBe(1024 * 1024);
});

test("a file that opens for a write after the time limit is let go", async ({ page }) => {
  await page.clock.install();
  await page.evaluate(async () => {
    globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("late.rdl", "disk"));
    shared.insert(0, "my ");
    rdlit.gate.holdFileWrites();
    globalThis.saving = shared.save();
    await rdlit.gate.fileStepAt("opening");
  });
  await page.clock.fastForward(6000);
  expect(await page.evaluate(async () => (await saving).outcome)).toBe("FileError:no-answer");
  await page.evaluate(async () => (await rdlit.gate.fileStepAt("opening")).go());
  // The browser removes no file that a page has open for a write.
  const removal = () =>
    page.evaluate(async () => {
      const directory = await navigator.storage.getDirectory();
      return directory.removeEntry("late.rdl").then(() => "removed", String);
    });
  await expect.poll(removal).toBe("removed");
});

test("a write that ends after a later save shows that the file has the older text", async ({
  page,
}) => {
  await page.clock.install();
  await page.evaluate(async () => {
    globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("slow.rdl", "disk"));
    shared.insert(0, "my ");
    const closing = rdlit.gate.holdFileClose();
    globalThis.saving = shared.save();
    globalThis.answer = closing.release;
    await closing.reached;
  });
  await page.clock.fastForward(31_000);
  await page.clock.fastForward(6000);
  const before = await page.evaluate(async () => {
    const { outcome } = await saving;
    shared.insert(0, "more ");
    const later = (await shared.save()).outcome;
    const { edited } = shared.view();
    answer();
    return { outcome, later, edited };
  });
  expect(before).toEqual({ outcome: "FileError:no-answer", later: "written", edited: false });
  const textOnDisk = () =>
    page.evaluate(async () => rdlit.textOf(await rdlit.fileOnDisk("slow.rdl")));
  await expect.poll(textOnDisk).toBe("my disk");
  await expect.poll(() => page.evaluate(() => shared.view().edited)).toBe(true);
  expect(await page.evaluate(() => shared.text())).toBe("more my disk");
  expect(await page.evaluate(async () => (await shared.save()).outcome)).toBe("written");
  expect(await textOnDisk()).toBe("more my disk");
});

test("a look at a slow disk ends before another tab gives up to take over", async ({ page }) => {
  const { reader } = await openInTwoTabs(page);
  await page.evaluate(async () => {
    await shared.flush();
    rdlit.gate.slowDisk(4000);
    rdlit.gate.tellAboutDisk();
    await new Promise((resolve) => setTimeout(resolve, 100));
  });
  expect(await reader.evaluate(() => shared.takeOver())).toBe("ok");
});

test("a save right after the opening takes the newer text of the disk first", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const file = await rdlit.fileOnDisk("first.rdl", "disk");
    const { view, close } = await rdlit.open(file);
    await close();
    await rdlit.writeOutside(file, "newer");
    rdlit.gate.allowAtOnce();
    return { outcome: await rdlit.openThenSave(view().id), disk: await rdlit.textOf(file) };
  });
  expect(result).toEqual({ outcome: "ok", disk: "newer" });
});

test("a save looks again after storage lost the document meanwhile", async ({ page }) => {
  const other = await ready(await page.context().newPage());
  await page.evaluate(async () => {
    const { gate } = rdlit;
    globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("taken.rdl", "disk"));
    gate.watchWork();
    gate.holdTransactions();
    shared.insert(0, "mine ");
    await gate.nextTransaction();
    globalThis.saving = shared.save();
    // The save now waits for that store, to store what it is going to write.
    await gate.untilIdle();
  });
  const opening = other.evaluate(async () => {
    void rdlit.gate.deleteStorage();
    globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("taken.rdl"));
    return shared.view().savesTo;
  });
  await expect.poll(() => other.evaluate(() => rdlit.gate.isIdentifying())).toBe(true);
  const saved = await page.evaluate(async () => {
    rdlit.gate.commitAll();
    const { outcome } = await saving;
    return {
      outcome,
      text: shared.text(),
      disk: await rdlit.textOf(await rdlit.fileOnDisk("taken.rdl")),
    };
  });
  expect(saved).toEqual({ outcome: "InUse", text: "mine disk", disk: "disk" });
  expect(await opening).toBe("file");
});

test("a save looks again after storage lost the document while it prepares the text", async ({
  page,
}) => {
  const other = await ready(await page.context().newPage());
  await page.evaluate(async () => {
    globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("taken.rdl", "disk"));
    shared.insert(0, "mine ");
    await shared.flush();
    const encoding = rdlit.gate.holdEncoding();
    globalThis.saving = shared.save();
    globalThis.answer = encoding.release;
    await encoding.reached;
  });
  const theirs = await other.evaluate(async () => {
    await rdlit.gate.deleteStorage();
    globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("taken.rdl"));
    await shared.flush();
    return shared.view().savesTo;
  });
  await expect.poll(() => page.evaluate(() => shared.view().storage.state)).not.toBe("saved");
  const saved = await page.evaluate(async () => {
    // The document stores again on its own, and learns that storage does not know it.
    await new Promise((resolve) => setTimeout(resolve, 300));
    answer();
    const { outcome } = await saving;
    return {
      outcome,
      text: shared.text(),
      disk: await rdlit.textOf(await rdlit.fileOnDisk("taken.rdl")),
    };
  });
  expect(theirs).toBe("file");
  expect(saved).toEqual({ outcome: "InUse", text: "mine disk", disk: "disk" });
});

for (const kind of ["the own file", "another file"]) {
  test(`a document whose save to ${kind} fails still gives way`, async ({ page }) => {
    const result = await page.evaluate(async (isOwn) => {
      const { gate } = rdlit;
      const file = await rdlit.fileOnDisk("way.rdl", "disk");
      const older = await rdlit.open(file);
      older.insert(0, "unsaved ");
      await older.close();
      gate.loseStorage(true);
      const document = await rdlit.open(file);
      gate.chooseInDialog(await rdlit.fileOnDisk("other.rdl", ""));
      if (isOwn) await rdlit.writeOutside(file, "");
      gate.failFileWrite();
      const { outcome } = await document.save(isOwn ? undefined : "elsewhere");
      gate.loseStorage(false);
      await document.flush();
      return { outcome, isOlder: document.view().id === older.view().id, text: document.text() };
    }, kind === "the own file");
    expect(result).toEqual({ outcome: "FileError:denied", isOlder: true, text: "unsaved disk" });
  });
}

test("a document stays closed until storage knows that it lost its file", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { gate } = rdlit;
    const file = await rdlit.fileOnDisk("claimed.rdl", "disk");
    const older = await rdlit.open(file);
    await older.close();
    const { id } = older.view();
    gate.loseStorage(true);
    const newer = await rdlit.open(file);
    newer.insert(0, "newer ");
    gate.holdTransactions();
    gate.loseStorage(false);
    const flushing = newer.flush();
    const claiming = await gate.nextTransaction();
    const during = [await gate.isMarked(id), await gate.isIdentifying()];
    await claiming.commit();
    claiming.acknowledge();
    await flushing;
    return { during, after: [await gate.isMarked(id), await gate.isIdentifying()] };
  });
  expect(result).toEqual({ during: [true, true], after: [false, false] });
});

test("a document that closes while it looks for an older one does not become it", async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const { gate } = rdlit;
    const file = await rdlit.fileOnDisk("ends.rdl", "disk");
    const older = await rdlit.open(file);
    older.insert(0, "older ");
    await older.close();
    gate.loseStorage(true);
    const document = await rdlit.open(file);
    const { id } = document.view();
    gate.loseStorage(false);
    const read = gate.holdReadAnswer();
    void document.flush();
    await read.reached;
    let written = 0;
    const closing = document.close();
    document.subscribe(({ view }) => {
      if (view.access === "write") written += 1;
    });
    read.release();
    await closing;
    return { written, isSame: document.view().id === id };
  });
  expect(result).toEqual({ written: 0, isSame: true });
});

test("a look at the disk from before a save changes nothing after it", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { gate } = rdlit;
    const file = await rdlit.fileOnDisk("looked.rdl", "disk");
    const document = await rdlit.open(file);
    document.insert(0, "my ");
    const read = gate.holdFileText();
    gate.tellAboutDisk();
    await read.reached;
    const saving = document.save();
    await rdlit.soon(saving);
    read.release();
    const { outcome } = await saving;
    await document.flush();
    const { edited, conflict } = document.view();
    const diskChanged = conflict !== undefined;
    return { outcome, edited, diskChanged, text: document.text(), disk: await rdlit.textOf(file) };
  });
  expect(result).toEqual({
    outcome: "written",
    edited: false,
    diskChanged: false,
    text: "my disk",
    disk: "my disk",
  });
});

test("many changes on disk are read one at a time, and the newest wins", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { gate } = rdlit;
    const file = await rdlit.fileOnDisk("busy.rdl", "disk");
    const document = await rdlit.open(file);
    const count = gate.countFileReads();
    const read = gate.holdFileRead();
    gate.tellAboutDisk();
    await read.reached;
    for (let time = 0; time < 50; time += 1) gate.tellAboutDisk();
    await rdlit.writeOutside(file, "newest");
    await new Promise((resolve) => setTimeout(resolve, 100));
    read.release();
    await rdlit.until(document, () => document.text() === "newest");
    await new Promise((resolve) => setTimeout(resolve, 100));
    return count();
  });
  expect(result).toBeLessThanOrEqual(2);
});

test("a take-over during a read shows each change once", async ({ page }) => {
  const { reader } = await openInTwoTabs(page);
  await reader.evaluate(async () => {
    const read = rdlit.gate.holdReadAnswer();
    globalThis.shown = rdlit.follow(shared);
    globalThis.answer = read.release;
    void read.reached.then(() => Object.assign(globalThis, { isReading: true }));
  });
  await page.evaluate(async () => {
    shared.insert(0, "first ");
    await shared.flush();
  });
  await reader.waitForFunction(() => "isReading" in globalThis);
  const result = await reader.evaluate(async () => {
    const taking = shared.takeOver();
    await rdlit.soon(taking);
    shared.insert(0, "early ");
    await shared.flush();
    answer();
    const taken = await taking;
    shared.insert(0, "second ");
    await shared.flush();
    return { taken, isSame: shown() === shared.text(), text: shared.text() };
  });
  expect(result).toEqual({ taken: "ok", isSame: true, text: "second first disk" });
});

test("a reading tab that loads the document again tells what changed", async ({ page }) => {
  const { reader, id } = await openInTwoTabs(page);
  const shown = await reader.evaluateHandle(async (known) => {
    rdlit.gate.holdNews();
    globalThis.shared = await rdlit.open(known);
    return rdlit.follow(shared);
  }, id);
  await page.evaluate(async () => {
    rdlit.gate.chooseInDialog(await rdlit.fileOnDisk("moved.rdl", ""));
    shared.insert(0, "typed ");
    await shared.save("elsewhere");
  });
  await expect.poll(() => reader.evaluate(() => rdlit.gate.deliverNews())).toBe(true);
  await expect.poll(() => reader.evaluate(() => shared.view().name)).toBe("moved.rdl");
  expect(await reader.evaluate(() => shared.text())).toBe("typed disk");
  expect(await shown.evaluate((text) => text())).toBe("typed disk");
});

test("without storage, another tab hears that a save changed the file", async ({ page }) => {
  const other = await ready(await page.context().newPage());
  for (const tab of [page, other]) {
    await tab.evaluate(async () => {
      rdlit.gate.loseStorage(true);
      globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("told.rdl", "disk"));
    });
  }
  await page.evaluate(async () => {
    shared.insert(0, "my ");
    await shared.save();
  });
  await expect.poll(() => other.evaluate(() => shared.text())).toBe("my disk");
});

test("a tab that waited too long to identify a file keeps nobody waiting", async ({ page }) => {
  await page.clock.install();
  await page.evaluate(async () => {
    const { gate } = rdlit;
    globalThis.shared = await rdlit.open(new File(["text"], "late.rdl"));
    gate.chooseInDialog(await rdlit.fileOnDisk("chosen.rdl", ""));
    gate.holdFileWrites();
    const held = Promise.withResolvers<void>();
    void gate.whileIdentifying(() => held.promise);
    globalThis.saving = shared.save("elsewhere");
    globalThis.answer = held.resolve;
    await gate.untilIdentifying();
  });
  await page.clock.fastForward(5100);
  const result = await page.evaluate(async () => {
    const { gate } = rdlit;
    const opening = await gate.fileStepAt("opening");
    answer();
    await new Promise((resolve) => setTimeout(resolve, 50));
    const isIdentifying = await gate.isIdentifying();
    opening.go();
    (await gate.fileStepAt("closed")).go();
    return { isIdentifying, outcome: (await saving).outcome };
  });
  expect(result).toEqual({ isIdentifying: false, outcome: "written" });
});

for (const edited of [false, true]) {
  const what = edited ? "asks about edits" : "does not ask about a file without edits";
  test(`without storage, a page that closes ${what}`, async ({ page }) => {
    await page.evaluate(async (hasEdits) => {
      rdlit.gate.loseStorage(true);
      globalThis.shared = await rdlit.open(new File(["text"], "leave.rdl"));
      if (hasEdits) shared.insert(0, "my ");
    }, edited);
    // The browser asks only on a page that the user touched.
    await page.mouse.click(10, 10);
    const asked = page.waitForEvent("dialog").then(async (dialog) => {
      await dialog.accept();
      return dialog.type();
    });
    const left = page.waitForEvent("close").then(() => "closed");
    await page.close({ runBeforeUnload: true });
    expect(await Promise.race([asked, left])).toBe(edited ? "beforeunload" : "closed");
    await left;
    void asked.catch(() => undefined);
  });
}
