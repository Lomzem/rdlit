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
