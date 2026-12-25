import { expect, type Page } from "@playwright/test";
import { blockStorage, ready, test } from "./fixture.ts";

/** Leaves an older document with an edit for the file "known.rdl", and a newer document. */
function leaveOlder(page: Page) {
  return page.evaluate(async () => {
    const older = await rdlit.open(await rdlit.fileOnDisk("known.rdl", "disk"));
    older.insert(0, "older ");
    await older.close();
    const other = await rdlit.open({ newFile: "other.rdl" });
    await other.close();
    return older.view().id;
  });
}

/** Opens "known.rdl" as `shared` while the storage does not answer. */
function openBlocked(page: Page) {
  return page.evaluate(async () => {
    globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("known.rdl"));
    globalThis.followed = shared.text();
    shared.subscribe(({ changes }) => {
      for (const { from, to, insert } of changes) {
        followed = followed.slice(0, from) + insert + followed.slice(to);
      }
    });
    return { text: shared.text(), storage: shared.view().storage };
  });
}

function untilStored(page: Page) {
  return page.evaluate(() => rdlit.until(shared, ({ storage }) => storage.state === "saved"));
}

const BLOCKED = { text: "disk", storage: { state: "unsaved", reason: "blocked" } };

test("a chosen copy never continues a document that has a file on disk", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const file = await rdlit.fileOnDisk("same.rdl", "text");
    const onDisk = await rdlit.open(file);
    await onDisk.close();
    const copy = await rdlit.open(new File(["text"], "same.rdl"));
    copy.insert(0, "copy ");
    const chosen = await rdlit.fileOnDisk("elsewhere.rdl");
    rdlit.gate.chooseInDialog(chosen);
    const { outcome } = await copy.save();
    return {
      isOther: copy.view().id !== onDisk.view().id,
      outcome,
      file: await rdlit.textOf(file),
      chosen: await rdlit.textOf(chosen),
    };
  });
  expect(result).toEqual({ isOther: true, outcome: "written", file: "text", chosen: "copy text" });
});

test("a file without edits continues its stored document when storage is back", async ({
  page,
  context,
}) => {
  const older = await leaveOlder(page);
  const release = await blockStorage(context);
  expect(await openBlocked(page)).toEqual(BLOCKED);
  await release();
  await untilStored(page);
  const joined = await page.evaluate(async () => {
    const { id, access, canUndo } = shared.view();
    const text = shared.text();
    shared.undo();
    await shared.flush();
    return { id, access, canUndo, text, followed, count: (await rdlit.recent()).length };
  });
  expect(joined).toEqual({
    id: older,
    access: "write",
    canUndo: true,
    text: "older disk",
    followed: "disk",
    count: 2,
  });
});

test("a file with edits and its older document both stay, and one of them has the file", async ({
  page,
  context,
}) => {
  const older = await leaveOlder(page);
  const release = await blockStorage(context);
  expect(await openBlocked(page)).toEqual(BLOCKED);
  await page.evaluate(() => shared.insert(0, "newer "));
  await release();
  await untilStored(page);
  const result = await page.evaluate(async (known) => {
    const { id, savesTo } = shared.view();
    const recent = (await rdlit.recent()).map((summary) => summary.id);
    const kept = await rdlit.open(known);
    await shared.close();
    const again = await rdlit.open(await rdlit.fileOnDisk("known.rdl"));
    return {
      first: recent.indexOf(id),
      second: recent.indexOf(known),
      savesTo,
      again: again.text(),
      kept: { text: kept.text(), hasFile: kept.view().savesTo === "file" },
    };
  }, older);
  expect(result).toEqual({
    first: 0,
    second: 1,
    savesTo: "file",
    again: "newer disk",
    kept: { text: "older disk", hasFile: false },
  });
});

for (const edited of [false, true]) {
  const what = edited ? "with edits leaves the file to" : "without edits reads along with";
  test(`a file ${what} another tab when storage is back`, async ({ page, context }) => {
    const other = await ready(await context.newPage());
    const older = await leaveOlder(page);
    const release = await blockStorage(context);
    expect(await openBlocked(page)).toEqual(BLOCKED);
    if (edited) await page.evaluate(() => shared.insert(0, "newer "));
    // The page cannot identify its file before the other tab has the document open.
    const opening = other.evaluate(
      (known) =>
        navigator.locks.request("rdlit:identify", async () => {
          document.title = "waiting";
          while ((await rdlit.openOutcome(known)) !== "ok");
          globalThis.shared = await rdlit.open(known);
        }),
      older,
    );
    await expect(other).toHaveTitle("waiting");
    await release();
    await opening;
    expect(await other.evaluate(() => shared.view().access)).toBe("write");
    await untilStored(page);
    const view = await page.evaluate(() => {
      const { access, savesTo } = shared.view();
      return { access, hasFile: savesTo === "file", text: shared.text() };
    });
    expect(view).toEqual(
      edited
        ? { access: "write", hasFile: false, text: "newer disk" }
        : { access: "read", hasFile: true, text: "older disk" },
    );
  });
}

test("a file that closes without edits leaves its stored document alone", async ({
  page,
  context,
}) => {
  const older = await leaveOlder(page);
  const release = await blockStorage(context);
  expect(await openBlocked(page)).toEqual(BLOCKED);
  await release();
  const result = await page.evaluate(async () => {
    await shared.close();
    const again = await rdlit.open(await rdlit.fileOnDisk("known.rdl"));
    return { id: again.view().id, text: again.text(), count: (await rdlit.recent()).length };
  });
  expect(result).toEqual({ id: older, text: "older disk", count: 2 });
});

test("a slow tab that identifies a file does not hide the stored edits", async ({
  page,
  context,
}) => {
  const other = await ready(await context.newPage());
  const older = await leaveOlder(page);
  await other.evaluate(() => {
    void navigator.locks.request(
      "rdlit:identify",
      () => new Promise((resolve) => setTimeout(resolve, 6000)),
    );
  });
  expect(await openBlocked(page)).toEqual(BLOCKED);
  await untilStored(page);
  expect(await page.evaluate(() => [shared.view().id, shared.text(), followed])).toEqual([
    older,
    "older disk",
    "older disk",
  ]);
});

test("a file chosen without storage gets one owner when storage is back", async ({
  page,
  context,
}) => {
  const older = await leaveOlder(page);
  await page.evaluate(async () => {
    globalThis.shared = await rdlit.open({ newFile: "mine.rdl" });
    shared.insert(0, "mine");
    await shared.flush();
  });
  const release = await blockStorage(context);
  const outcome = await page.evaluate(async () => {
    rdlit.gate.chooseInDialog(await rdlit.fileOnDisk("known.rdl"));
    return (await shared.save()).outcome;
  });
  expect(outcome).toBe("written");
  await release();
  await untilStored(page);
  const result = await page.evaluate(async (known) => {
    const kept = await rdlit.open(known);
    await shared.close();
    const again = await rdlit.open(await rdlit.fileOnDisk("known.rdl"));
    return {
      isMine: again.view().id === shared.view().id,
      kept: { text: kept.text(), hasFile: kept.view().savesTo === "file" },
    };
  }, older);
  expect(result).toEqual({ isMine: true, kept: { text: "older disk", hasFile: false } });
});

test("storing after the document closed asks for no lock", async ({ page, context }) => {
  await leaveOlder(page);
  const release = await blockStorage(context);
  expect(await openBlocked(page)).toEqual(BLOCKED);
  await page.evaluate(async () => {
    shared.insert(0, "newer ");
    await shared.close();
  });
  await release();
  const result = await page.evaluate(() =>
    // A request for this lock would have to wait here.
    navigator.locks.request("rdlit:identify", async () => {
      const flushing = shared.flush();
      const awaited = await rdlit.gate.awaitedLocks();
      return { awaited, outcome: await flushing, locks: await rdlit.gate.countLocks() };
    }),
  );
  expect(result).toEqual({ awaited: [], outcome: "StorageError:blocked", locks: 1 });
  expect(await page.evaluate(async () => (await rdlit.recent()).length)).toBe(2);
});

test("no document takes a file while the document of the file opens", async ({ page, context }) => {
  const older = await leaveOlder(page);
  const other = await ready(await context.newPage());
  await other.evaluate(async () => {
    globalThis.shared = await rdlit.open({ newFile: "taking.rdl" });
    shared.insert(0, "taking");
    await shared.flush();
    rdlit.gate.chooseInDialog(await rdlit.fileOnDisk("known.rdl"));
  });
  const opening = await page.evaluateHandle(async () => {
    const file = await rdlit.fileOnDisk("known.rdl");
    const { reached, release } = rdlit.gate.holdOpening();
    const opened = rdlit.open(file);
    await reached;
    return { opened, release };
  });
  const saving = other.evaluate(async () => {
    const saved = shared.save();
    await Promise.race([saved, rdlit.gate.untilAwaited("rdlit:identify")]);
    document.title = "tried";
    return (await saved).outcome;
  });
  await expect(other).toHaveTitle("tried");
  const opened = await opening.evaluate(async (held) => {
    held.release();
    const session = await held.opened;
    return { id: session.view().id, text: session.text(), savesTo: session.view().savesTo };
  });
  expect(opened).toEqual({ id: older, text: "older disk", savesTo: "file" });
  expect(await saving).toBe("InUse");
  const owners = await page.evaluate(() => rdlit.gate.ownersOf(["known.rdl"]));
  expect(owners).toEqual([1]);
  const disk = await page.evaluate(async () => rdlit.textOf(await rdlit.fileOnDisk("known.rdl")));
  expect(disk).toBe("disk");
});

for (const then of ["flush", "close"] as const) {
  test(`${then} covers an edit made while the document stores for the first time`, async ({
    page,
  }) => {
    const result = await page.evaluate(async (last) => {
      const { gate } = rdlit;
      const file = await rdlit.fileOnDisk("typing.rdl", "disk");
      gate.loseStorage(true);
      const document = await rdlit.open(file);
      document.insert(0, "one ");
      gate.holdTransactions();
      gate.loseStorage(false);
      const first = document.flush();
      const transaction = await gate.nextTransaction();
      document.insert(0, "two ");
      const ending = document[last]();
      await transaction.commit();
      transaction.acknowledge();
      gate.commitAll();
      await ending;
      const { revision, storedRevision } = document.view();
      await first;
      await document.close();
      const again = await rdlit.open(document.view().id);
      return { revision, storedRevision, again: again.text() };
    }, then);
    expect(result).toEqual({ revision: 2, storedRevision: 2, again: "two one disk" });
  });
}

test("a writer keeps an edit that the quota refuses during the hand-over", async ({ page }) => {
  const reader = await ready(await page.context().newPage());
  const id = await page.evaluate(async () => {
    globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("first.rdl", "disk"));
    await shared.flush();
    return shared.view().id;
  });
  await reader.evaluate(async (known) => {
    globalThis.shared = await rdlit.open(known);
  }, id);
  await page.evaluate(async () => {
    const { gate } = rdlit;
    gate.chooseInDialog(await rdlit.fileOnDisk("second.rdl"));
    gate.loseStorage(true);
    await shared.save("elsewhere");
    gate.holdTransactions();
    gate.loseStorage(false);
    void shared.flush();
    await gate.nextTransaction();
    shared.insert(0, "typed ");
  });
  const taking = reader.evaluate(() => shared.takeOver());
  await expect.poll(() => page.evaluate(() => shared.view().access)).toBe("read");
  await page.evaluate(async () => {
    const { gate } = rdlit;
    const transaction = await gate.nextTransaction();
    await transaction.commit();
    transaction.acknowledge();
    await (await gate.nextTransaction()).refuse();
  });
  expect(await taking).toBe("TakeOverRefused:quota");
  await expect
    .poll(() => page.evaluate(() => [shared.view().access, shared.text()]))
    .toEqual(["write", "typed disk"]);
});

test("a document that storage lost does not get its file back from the new owner", async ({
  page,
}) => {
  const reader = await ready(await page.context().newPage());
  const id = await page.evaluate(async () => {
    globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("lost.rdl", "disk"));
    shared.insert(0, "first ");
    await shared.flush();
    return shared.view().id;
  });
  await reader.evaluate(async (known) => {
    globalThis.shared = await rdlit.open(known);
  }, id);
  await page.evaluate(async () => {
    await shared.close();
    await new Promise((resolve) => {
      indexedDB.deleteDatabase("rdlit").addEventListener("success", resolve);
    });
    globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("lost.rdl"));
    await shared.flush();
  });
  const again = await reader.evaluate(async () => {
    const taken = await shared.takeOver();
    const flushed = await shared.flush();
    return { taken, flushed, text: shared.text(), hasFile: shared.view().savesTo === "file" };
  });
  expect(again).toEqual({ taken: "ok", flushed: "ok", text: "first disk", hasFile: false });
  expect(await page.evaluate(() => rdlit.gate.ownersOf(["lost.rdl"]))).toEqual([1]);
});

for (const action of ["save", "flush", "close"] as const) {
  test(`${action} continues the older document of a file without edits`, async ({ page }) => {
    await leaveOlder(page);
    const result = await page.evaluate(async (what) => {
      const { gate } = rdlit;
      const file = await rdlit.fileOnDisk("known.rdl");
      gate.loseStorage(true);
      const document = await rdlit.open(file);
      gate.loseStorage(false);
      await document[what]();
      const text = document.text();
      await document.flush();
      const { storage } = document.view();
      await document.close();
      const again = await rdlit.open(file);
      const known = (await rdlit.recent()).length;
      return { text, storage: storage.state, again: again.text(), known };
    }, action);
    expect(result).toEqual({
      // A document that closes has nothing to continue.
      text: action === "close" ? "disk" : "older disk",
      storage: "saved",
      again: "older disk",
      known: 2,
    });
  });
}

test("flush stores again what storage loses while the store runs", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { gate } = rdlit;
    const document = await rdlit.open(await rdlit.fileOnDisk("lost.rdl", "disk"));
    gate.holdTransactions();
    document.insert(0, "typed ");
    // The next attempt of the document itself comes later than this flush.
    await (await gate.nextTransaction()).refuse();
    const flushing = document.flush();
    await gate.nextTransaction();
    const deleted = new Promise((resolve) => {
      indexedDB.deleteDatabase("rdlit").addEventListener("success", resolve);
    });
    await rdlit.until(document, ({ storedRevision }) => storedRevision === 0);
    gate.commitAll();
    const flushed = await flushing;
    const { storedRevision } = document.view();
    await deleted;
    await document.close();
    const again = await rdlit.open(document.view().id);
    return { flushed, storedRevision, again: again.text() };
  });
  expect(result).toEqual({ flushed: "ok", storedRevision: 1, again: "typed disk" });
});

for (const at of ["opening", "closed"] as const) {
  test(`a save elsewhere does not wait for itself without storage from ${at}`, async ({ page }) => {
    const result = await page.evaluate(async (stop) => {
      const { gate } = rdlit;
      const document = await rdlit.open(await rdlit.fileOnDisk("from.rdl", "disk"));
      gate.chooseInDialog(await rdlit.fileOnDisk("to.rdl"));
      gate.holdFileWrites();
      const saving = document.save("elsewhere");
      const opening = await gate.fileStepAt("opening");
      if (stop === "opening") gate.loseStorage(true);
      opening.go();
      const closed = await gate.fileStepAt("closed");
      gate.loseStorage(true);
      const start = performance.now();
      closed.go();
      const { outcome } = await saving;
      return { outcome, isLate: performance.now() - start > 2000 };
    }, at);
    expect(result).toEqual({ outcome: "written", isLate: false });
  });
}

test("a joined document has the newest text of the disk after the first flush", async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const { gate } = rdlit;
    const file = await rdlit.fileOnDisk("changed.rdl", "old");
    const older = await rdlit.open(file);
    await older.close();
    await rdlit.writeOutside(file, "new");
    gate.loseStorage(true);
    const document = await rdlit.open(file);
    gate.loseStorage(false);
    await document.flush();
    const { id, storage } = document.view();
    return { isOlder: id === older.view().id, storage: storage.state, text: document.text() };
  });
  expect(result).toEqual({ isOlder: true, storage: "saved", text: "new" });
});

test("a save reads along with another tab that writes the older document", async ({ page }) => {
  const other = await ready(await page.context().newPage());
  const older = await leaveOlder(page);
  await page.evaluate(async () => {
    rdlit.gate.loseStorage(true);
    globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("known.rdl"));
  });
  await other.evaluate(async (known) => {
    globalThis.shared = await rdlit.open(known);
  }, older);
  const result = await page.evaluate(async () => {
    rdlit.gate.loseStorage(false);
    const { outcome } = await shared.save();
    const { id, access, savesTo } = shared.view();
    return { outcome, id, access, savesTo, text: shared.text() };
  });
  expect(result).toEqual({
    outcome: "ReadOnly",
    id: older,
    access: "read",
    savesTo: "file",
    text: "older disk",
  });
});

test("a file whose dialog is dismissed still continues its older document", async ({ page }) => {
  const older = await leaveOlder(page);
  const result = await page.evaluate(async () => {
    const { gate } = rdlit;
    const file = await rdlit.fileOnDisk("known.rdl");
    gate.loseStorage(true);
    const document = await rdlit.open(file);
    gate.dismissDialog();
    const { outcome } = await document.save("elsewhere");
    gate.loseStorage(false);
    await document.flush();
    return { outcome, id: document.view().id, text: document.text() };
  });
  expect(result).toEqual({ outcome: "Cancelled", id: older, text: "older disk" });
});
