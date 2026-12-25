import { expect, type Page } from "@playwright/test";
import { ready, test } from "./fixture.ts";

/** Opens "one.rdl" twice in one page: `first` is stored, `second` opened without storage. */
function openBoth(page: Page, isFirstOpen: boolean) {
  return page.evaluate(async (stays) => {
    const file = await rdlit.fileOnDisk("one.rdl", "disk");
    const first = await rdlit.open(file);
    first.insert(0, "first ");
    await first.flush();
    if (!stays) await first.close();
    rdlit.gate.loseStorage(true);
    globalThis.opened = [first, await rdlit.open(file)];
  }, isFirstOpen);
}

/** Storage comes back while the save of `second` reads the disk. Tells what the save did. */
function saveWhileStorageReturns(page: Page) {
  return page.evaluate(async () => {
    const [, second] = opened;
    const file = await rdlit.fileOnDisk("one.rdl");
    const read = rdlit.gate.holdFileRead();
    const saving = second?.save();
    await read.reached;
    rdlit.gate.loseStorage(false);
    // On its own, this could change who writes or take the file away.
    const flushing = second?.flush();
    await Promise.race([flushing, new Promise((resolve) => setTimeout(resolve, 300))]);
    read.release();
    const saved = await saving;
    await flushing;
    const view = second?.view();
    return {
      outcome: saved?.outcome,
      text: second?.text(),
      access: view?.access,
      edited: view?.edited,
      disk: await rdlit.textOf(file),
    };
  });
}

test("a save does not write for a document that another tab writes", async ({ page }) => {
  await openBoth(page, true);
  await page.evaluate(async () => rdlit.fileOnDisk("one.rdl", ""));
  expect(await saveWhileStorageReturns(page)).toEqual({
    outcome: "ReadOnly",
    text: "first disk",
    access: "read",
    edited: true,
    disk: "",
  });
});

test("a save writes the older document that continues meanwhile", async ({ page }) => {
  await openBoth(page, false);
  expect(await saveWhileStorageReturns(page)).toEqual({
    outcome: "written",
    text: "first disk",
    access: "write",
    edited: false,
    disk: "first disk",
  });
});

test("a save does not write a file that turns out to be open in another tab", async ({ page }) => {
  await openBoth(page, true);
  await page.evaluate(() => opened[1]?.insert(0, "second "));
  expect(await saveWhileStorageReturns(page)).toEqual({
    outcome: "InUse",
    text: "second disk",
    access: "write",
    edited: true,
    disk: "disk",
  });
});

test("a save decides again after the user answered", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { gate } = rdlit;
    const file = await rdlit.fileOnDisk("asked.rdl", "disk");
    const first = await rdlit.open(file);
    first.insert(0, "first ");
    await first.flush();
    // The attempts to store get rare, so none of them finds out before the save.
    gate.refuseTransactions(true);
    first.insert(0, "more ");
    await new Promise((resolve) => setTimeout(resolve, 1700));
    const question = gate.holdPermission();
    const saving = first.save();
    await question.reached;
    await gate.deleteStorage();
    gate.refuseTransactions(false);
    const second = await rdlit.open(file);
    second.insert(0, "second ");
    await second.flush();
    question.release();
    const { outcome } = await saving;
    return {
      outcome,
      edited: first.view().edited,
      diskChanged: second.view().conflict !== undefined,
      disk: await rdlit.textOf(file),
    };
  });
  expect(result).toEqual({ outcome: "InUse", edited: true, diskChanged: false, disk: "disk" });
});

test("nothing waits for a question to the user", async ({ page }) => {
  const reader = await ready(await page.context().newPage());
  const id = await page.evaluate(async () => {
    globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("question.rdl", "disk"));
    const question = rdlit.gate.holdPermission();
    globalThis.saving = shared.save();
    globalThis.answer = question.release;
    await question.reached;
    shared.insert(0, "typed ");
    return shared.view().id;
  });
  expect(await page.evaluate(() => shared.flush())).toBe("ok");
  const taken = await reader.evaluate(async (known) => {
    globalThis.shared = await rdlit.open(known);
    return { outcome: await shared.takeOver(), text: shared.text() };
  }, id);
  expect(taken).toEqual({ outcome: "ok", text: "typed disk" });
  const saved = await page.evaluate(async () => {
    answer();
    return (await saving).outcome;
  });
  expect(saved).toBe("ReadOnly");
});

test("a dialog that ends after another document continues saves nothing", async ({ page }) => {
  await openBoth(page, false);
  const result = await page.evaluate(async () => {
    const [, second] = opened;
    const chosen = await rdlit.fileOnDisk("chosen.rdl", "chosen");
    const choose = rdlit.gate.holdDialog(chosen);
    const saving = second?.save("elsewhere");
    rdlit.gate.loseStorage(false);
    await second?.flush();
    choose();
    const saved = await saving;
    return { outcome: saved?.outcome, text: second?.text(), disk: await rdlit.textOf(chosen) };
  });
  expect(result).toEqual({ outcome: "ReadOnly", text: "first disk", disk: "chosen" });
});

test("a document whose first store fails still gives way to a later one with edits", async ({
  page,
}) => {
  const other = await ready(await page.context().newPage());
  await page.evaluate(async () => {
    rdlit.gate.refuseTransactions(true);
    globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("first.rdl", "disk"));
  });
  await other.evaluate(async () => {
    const document = await rdlit.open(await rdlit.fileOnDisk("first.rdl"));
    document.insert(0, "important ");
    await document.close();
  });
  const text = await page.evaluate(async () => {
    rdlit.gate.refuseTransactions(false);
    await shared.flush();
    return shared.text();
  });
  expect(text).toBe("important disk");
});

test("a file keeps one document after a first store that failed", async ({ page }) => {
  const other = await ready(await page.context().newPage());
  await page.evaluate(async () => {
    rdlit.gate.refuseTransactions(true);
    globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("owned.rdl", "disk"));
    shared.insert(0, "mine ");
    await shared.flush();
  });
  await other.evaluate(async () => {
    globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("owned.rdl"));
    shared.insert(0, "theirs ");
    await shared.flush();
  });
  const result = await page.evaluate(async () => {
    rdlit.gate.refuseTransactions(false);
    const flushed = await shared.flush();
    return { flushed, text: shared.text(), owners: await rdlit.gate.ownersOf(["owned.rdl"]) };
  });
  expect(result).toEqual({ flushed: "ok", text: "mine disk", owners: [1] });
});

test("a text without a user's edit gives way, also after the disk changed", async ({ page }) => {
  await openBoth(page, false);
  const text = await page.evaluate(async () => {
    const [, second] = opened;
    await rdlit.writeOutside(await rdlit.fileOnDisk("one.rdl"), "newer");
    const other = await rdlit.open({ newFile: "other.rdl" });
    rdlit.gate.chooseInDialog(await rdlit.fileOnDisk("other.rdl"));
    // This tells every document to look at the disk.
    await other.save();
    if (second) await rdlit.until(second, () => second.text() === "newer");
    rdlit.gate.loseStorage(false);
    await second?.flush();
    return second?.text();
  });
  expect(text).toBe("first disk");
});

test("a document that loses its file forgets that the disk changed", async ({ page }) => {
  await openBoth(page, true);
  const result = await page.evaluate(async () => {
    const [, second] = opened;
    second?.insert(0, "second ");
    await rdlit.writeOutside(await rdlit.fileOnDisk("one.rdl"), "outside");
    const saved = await second?.save();
    const before = second?.view().conflict !== undefined;
    rdlit.gate.loseStorage(false);
    await second?.flush();
    const view = second?.view();
    return {
      outcome: saved?.outcome,
      before,
      after: view?.conflict !== undefined,
      hasFile: view?.savesTo === "file",
    };
  });
  expect(result).toEqual({ outcome: "Conflict", before: true, after: false, hasFile: false });
});

test("a document that moves to another file forgets that the old one changed", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const file = await rdlit.fileOnDisk("left.rdl", "disk");
    const document = await rdlit.open(file);
    document.insert(0, "mine ");
    await rdlit.writeOutside(file, "outside");
    await document.save();
    const before = document.view().conflict !== undefined;
    rdlit.gate.chooseInDialog(await rdlit.fileOnDisk("right.rdl"));
    const { outcome } = await document.save("elsewhere");
    return { before, outcome, after: document.view().conflict !== undefined };
  });
  expect(result).toEqual({ before: true, outcome: "written", after: false });
});

test("a document stays closed until the store that takes its file ends", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { gate } = rdlit;
    const taken = await rdlit.open(await rdlit.fileOnDisk("taken.rdl", "taken"));
    await taken.close();
    const { id } = taken.view();
    const document = await rdlit.open(await rdlit.fileOnDisk("own.rdl", "mine"));
    gate.chooseInDialog(await rdlit.fileOnDisk("taken.rdl"));
    gate.holdTransactions();
    const saving = document.save("elsewhere");
    const intention = await gate.nextTransaction();
    await intention.commit();
    intention.acknowledge();
    const taking = await gate.nextTransaction();
    // A newer version of the app asks this one to let go of the storage.
    indexedDB.open("rdlit", 2);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const during = await gate.isMarked(id);
    await taking.commit();
    taking.acknowledge();
    await saving;
    return { during, after: await gate.isMarked(id) };
  });
  expect(result).toEqual({ during: true, after: false });
});

test("an edit during a save elsewhere is stored with the new file", async ({ page }) => {
  const text = await page.evaluate(async () => {
    const { gate } = rdlit;
    const document = await rdlit.open(await rdlit.fileOnDisk("from.rdl", "disk"));
    gate.chooseInDialog(await rdlit.fileOnDisk("to.rdl"));
    gate.holdTransactions();
    gate.holdFileWrites();
    const saving = document.save("elsewhere");
    const intention = await gate.nextTransaction();
    await intention.commit();
    intention.acknowledge();
    const opening = await gate.fileStepAt("opening");
    document.insert(0, "one ");
    const edit = await gate.nextTransaction();
    opening.go();
    (await gate.fileStepAt("closed")).go();
    // The move to the new file must wait for the store of the edit.
    await new Promise((resolve) => setTimeout(resolve, 100));
    await edit.commit();
    edit.acknowledge();
    const move = await gate.nextTransaction();
    document.insert(0, "two ");
    await move.commit();
    move.acknowledge();
    gate.commitAll();
    await saving;
    await document.close();
    return (await rdlit.open(document.view().id)).text();
  });
  expect(text).toBe("two one disk");
});

test("a writer that closes during a hand-over stores its edit and lets go", async ({ page }) => {
  const reader = await ready(await page.context().newPage());
  const id = await page.evaluate(async () => {
    globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("closing.rdl", "disk"));
    return shared.view().id;
  });
  await reader.evaluate(async (known) => {
    globalThis.shared = await rdlit.open(known);
  }, id);
  await page.evaluate(async () => {
    rdlit.gate.holdTransactions();
    shared.insert(0, "last ");
    await rdlit.gate.nextTransaction();
  });
  const taking = reader.evaluate(() => shared.takeOver());
  await expect.poll(() => page.evaluate(() => shared.view().access)).toBe("read");
  const last = await page.evaluate(async () => {
    const closing = shared.close();
    rdlit.gate.commitAll();
    await closing;
    const { storage, revision, storedRevision } = shared.view();
    return { state: storage.state, revision, storedRevision };
  });
  expect(last).toEqual({ state: "saved", revision: 1, storedRevision: 1 });
  expect(await taking).toBe("ok");
  expect(await reader.evaluate(() => shared.text())).toBe("last disk");
});

test("a document that closes while it shows its hand-over lets go", async ({ page }) => {
  const reader = await ready(await page.context().newPage());
  const id = await page.evaluate(async () => {
    globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("a.rdl", "disk"));
    shared.insert(0, "last ");
    await shared.flush();
    return shared.view().id;
  });
  await reader.evaluate(async (known) => {
    globalThis.shared = await rdlit.open(known);
  }, id);
  await page.evaluate(() => {
    const shown: string[] = [];
    shared.subscribe(({ view }) => {
      shown.push(view.access);
      // The first one tells that it hands over, and the second one that it did.
      if (shown.length === 2) void shared.close();
    });
  });
  expect(await reader.evaluate(() => shared.takeOver())).toBe("ok");
  await reader.evaluate(() => shared.close());
  await expect.poll(() => page.evaluate(() => rdlit.gate.countLocks())).toBe(0);
});

test("a document that closes shows a refusal of its running store", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { gate } = rdlit;
    const document = await rdlit.open(await rdlit.fileOnDisk("refused.rdl", "disk"));
    gate.holdTransactions();
    document.insert(0, "typed ");
    const running = await gate.nextTransaction();
    const closing = document.close();
    await new Promise((resolve) => setTimeout(resolve, 50));
    await running.refuse();
    const last = await gate.nextTransaction();
    const during = document.view().storage;
    await last.commit();
    last.acknowledge();
    await closing;
    return { during, after: document.view().storage.state };
  });
  expect(result).toEqual({ during: { state: "unsaved", reason: "quota" }, after: "saved" });
});

test("a tab that gives up lets go of a lock that comes too late", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { gate } = rdlit;
    const first = await rdlit.open(new File(["text"], "late.rdl"));
    const { id } = first.view();
    const second = await rdlit.open(id);
    await first.close();
    const grant = gate.holdGrant();
    const taking = second.takeOver();
    await grant.reached;
    await second.close();
    await new Promise((resolve) => setTimeout(resolve, 50));
    grant.release();
    const taken = await taking;
    return { taken, isTaken: await gate.hasWriter(id) };
  });
  expect(result).toEqual({ taken: "TakeOverRefused:closed", isTaken: false });
});

test("a tab that takes over knows that the disk changed", async ({ page }) => {
  const reader = await ready(await page.context().newPage());
  const id = await page.evaluate(async () => {
    const file = await rdlit.fileOnDisk("looked.rdl", "disk");
    globalThis.shared = await rdlit.open(file);
    shared.insert(0, "mine ");
    await rdlit.writeOutside(file, "outside");
    return shared.view().id;
  });
  const access = await reader.evaluate(async (known) => {
    globalThis.shared = await rdlit.open(known);
    await shared.takeOver();
    await rdlit.until(shared, ({ conflict }) => conflict !== undefined);
    return shared.view().access;
  }, id);
  expect(access).toBe("write");
});

test("a full storage does not make a stored document look unsaved", async ({ page }) => {
  const storage = await page.evaluate(async () => {
    const file = await rdlit.fileOnDisk("full.rdl", "disk");
    const first = await rdlit.open(file);
    first.insert(0, "stored ");
    await first.close();
    rdlit.gate.refuseTransactions(true);
    return (await rdlit.open(file)).view().storage;
  });
  expect(storage).toEqual({ state: "saved" });
});

test("a tab whose store was refused still hears that storage is gone", async ({ page }) => {
  const other = await ready(await page.context().newPage());
  await page.evaluate(async () => {
    globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("deaf.rdl", "disk"));
    shared.insert(0, "one ");
    await shared.flush();
    rdlit.gate.refuseTransactions(true);
    shared.insert(0, "two ");
    await shared.flush();
  });
  await other.evaluate(async () => {
    await rdlit.gate.deleteStorage();
    globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("deaf.rdl"));
    shared.insert(0, "other ");
    await shared.flush();
  });
  expect(await page.evaluate(() => shared.view().storedRevision)).toBe(0);
  const result = await page.evaluate(async () => {
    rdlit.gate.refuseTransactions(false);
    const flushed = await shared.flush();
    const owners = await rdlit.gate.ownersOf(["deaf.rdl"]);
    return { flushed, owners, text: shared.text(), hasFile: shared.view().savesTo === "file" };
  });
  expect(result).toEqual({ flushed: "ok", owners: [1], text: "two one disk", hasFile: false });
});

/** Opens a document with a stored edit to write in `page` and to read in the returned page. */
async function openForHandOver(page: Page, isHearing: boolean) {
  const reader = await ready(await page.context().newPage());
  if (!isHearing) await reader.evaluate(() => rdlit.gate.holdNews());
  const id = await page.evaluate(async () => {
    globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("handed.rdl", "disk"));
    shared.insert(0, "first ");
    await shared.flush();
    return shared.view().id;
  });
  await reader.evaluate(async (known) => {
    globalThis.shared = await rdlit.open(known);
  }, id);
  return reader;
}

test("a writer lets go only while storage has its text", async ({ page }) => {
  const reader = await openForHandOver(page, false);
  await page.evaluate(() => {
    shared.insert(0, "typed ");
    const stop = shared.subscribe(({ view }) => {
      if (view.access !== "read") return;
      stop();
      // The next look at the locks comes after the store of the hand-over.
      rdlit.loseStorageAtLockQuery(shared);
    });
  });
  expect(await reader.evaluate(() => shared.takeOver())).toBe("TakeOverRefused:gone");
  const writer = await page.evaluate(() => ({ text: shared.text(), access: shared.view().access }));
  expect(writer).toEqual({ text: "typed first disk", access: "write" });
  await page.evaluate(() => rdlit.gate.loseStorage(false));
  expect(await reader.evaluate(() => shared.takeOver())).toBe("ok");
  expect(await reader.evaluate(() => shared.text())).toBe("typed first disk");
});

test("a question that waits behind another store still gets the text", async ({ page }) => {
  const reader = await openForHandOver(page, true);
  await page.evaluate(async () => {
    // Storage without the document makes each store wait for the lane.
    rdlit.gate.holdTransactions();
    await rdlit.gate.deleteStorage();
    shared.insert(0, "typed ");
    const first = await rdlit.gate.nextTransaction();
    await first.commit();
    first.acknowledge();
    await rdlit.gate.nextTransaction();
    void shared.flush();
    globalThis.asked = rdlit.gate.hearQuestion(shared.view().id);
  });
  const taking = reader.evaluate(() => shared.takeOver());
  const between = await page.evaluate(async () => {
    await asked;
    await rdlit.gate.heldTransaction()?.refuse();
    await rdlit.gate.nextTransaction();
    const { access } = shared.view();
    rdlit.gate.commitAll();
    return access;
  });
  expect(between).toBe("write");
  expect(await taking).toBe("ok");
  expect(await reader.evaluate(() => shared.text())).toBe("typed first disk");
  expect(await page.evaluate(() => shared.view().access)).toBe("read");
});

test("a tab that is behind does not go on after storage lost the newer text", async ({ page }) => {
  const reader = await openForHandOver(page, true);
  await reader.evaluate(() => rdlit.gate.loseStorage(true));
  await page.evaluate(async () => {
    shared.insert(0, "typed ");
    await shared.flush();
  });
  await reader.evaluate(() => rdlit.until(shared, ({ storage }) => storage.state === "stale"));
  const grant = await reader.evaluateHandle(() => rdlit.gate.holdGrant());
  const taking = reader.evaluate(() => shared.takeOver());
  await grant.evaluate(({ reached }) => reached);
  await page.evaluate(() => rdlit.gate.deleteStorage());
  await reader.evaluate(() => rdlit.gate.loseStorage(false));
  await grant.evaluate(({ release }) => release());
  expect(await taking).toBe("StorageError:gone");
  const result = await page.evaluate(async () => {
    const taken = await shared.takeOver();
    return { taken, text: shared.text(), stored: await shared.flush() };
  });
  expect(result).toEqual({ taken: "ok", text: "typed first disk", stored: "ok" });
  await expect.poll(() => reader.evaluate(() => shared.text())).toBe("typed first disk");
});

function moveTo(tab: Page, name: string) {
  return tab.evaluate(async (to) => {
    rdlit.gate.chooseInDialog(await rdlit.fileOnDisk(to));
    await shared.save("elsewhere");
  }, name);
}

test("a reading tab sees a file that is newer than one that storage lost", async ({ page }) => {
  const context = page.context();
  const [late, early] = [
    await ready(await context.newPage()),
    await ready(await context.newPage()),
  ];
  const id = await page.evaluate(async () => {
    globalThis.shared = await rdlit.open(new File(["text"], "first.rdl"));
    return shared.view().id;
  });
  await late.evaluate(() => rdlit.gate.holdNews());
  for (const reader of [late, early]) {
    await reader.evaluate(async (known) => {
      globalThis.shared = await rdlit.open(known);
    }, id);
  }
  await moveTo(page, "second.rdl");
  await expect.poll(() => early.evaluate(() => shared.view().name)).toBe("second.rdl");
  await page.evaluate(async () => {
    await shared.close();
    await rdlit.gate.deleteStorage();
  });
  expect(await late.evaluate(() => shared.takeOver())).toBe("ok");
  await moveTo(late, "third.rdl");
  await expect.poll(() => early.evaluate(() => shared.view().name)).toBe("third.rdl");
});

test("a save tells that the dialog emptied a file that nobody can read", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const file = await rdlit.fileOnDisk("unread.rdl", "disk");
    const document = await rdlit.open(file);
    // The real dialog empties the file.
    await rdlit.writeOutside(file, "");
    rdlit.gate.chooseInDialog(file);
    rdlit.gate.failFileRead();
    const { outcome, emptied } = await document.save("elsewhere");
    return { outcome, emptied, edited: document.view().edited };
  });
  expect(result).toEqual({ outcome: "FileError:failed", emptied: true, edited: true });
});

test("the last edits of a document that closes do not wait for a file write", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const session = await rdlit.open(await rdlit.fileOnDisk("one.rdl", "disk"));
    rdlit.gate.holdFileWrites();
    session.insert(0, "first ");
    const saving = session.save();
    const step = await rdlit.gate.fileStepAt("opening");
    await session.flush();
    rdlit.gate.holdTransactions();
    session.insert(0, "second ");
    const running = await rdlit.gate.nextTransaction();
    session.insert(0, "last ");
    const closing = session.close();
    await running.commit();
    running.acknowledge();
    rdlit.gate.commitAll();
    const limit = new Promise((resolve) => setTimeout(resolve, 2000));
    const stored = rdlit.until(session, ({ storedRevision }) => storedRevision === 3);
    await Promise.race([stored, limit]);
    const { storedRevision } = session.view();
    step.go();
    (await rdlit.gate.fileStepAt("closed")).go();
    await saving;
    await closing;
    return { storedRevision, end: session.view().storage.state };
  });
  expect(result).toEqual({ storedRevision: 3, end: "saved" });
});

test("flush succeeds when storage has its edits, also if a later store fails", async ({ page }) => {
  const flushed = await page.evaluate(async () => {
    const session = await rdlit.open(await rdlit.fileOnDisk("one.rdl", "disk"));
    await session.flush();
    rdlit.gate.holdTransactions();
    session.insert(0, "a");
    const first = await rdlit.gate.nextTransaction();
    const flushing = session.flush();
    session.insert(0, "b");
    await first.commit();
    first.acknowledge();
    await (await rdlit.gate.nextTransaction()).refuse();
    return flushing;
  });
  expect(flushed).toBe("ok");
});
