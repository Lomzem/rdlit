import { expect } from "@playwright/test";
import { ready, test } from "./fixture.ts";

test("a look takes the time that a large file on a slow drive needs, and holds up no take-over", async ({
  page,
}) => {
  const other = await ready(await page.context().newPage());
  const id = await page.evaluate(async () => {
    const large = "0123456789abcdef".repeat((9 * 256 * 1024) / 16);
    const file = await rdlit.fileOnDisk("large.rdl", large);
    globalThis.shared = await rdlit.open(file);
    await shared.flush();
    await rdlit.writeOutside(file, `newer ${large}`);
    rdlit.gate.slowDisk(400);
    shared.look();
    return shared.view().id;
  });
  const taken = await other.evaluate(async (known) => {
    globalThis.shared = await rdlit.open(known);
    const start = performance.now();
    const outcome = await shared.takeOver();
    return { outcome, isQuick: performance.now() - start < 1500 };
  }, id);
  expect(taken).toEqual({ outcome: "ok", isQuick: true });
  await other.close();
  const text = await page.evaluate(async () => {
    await shared.takeOver();
    await rdlit.until(shared, ({ unread }) => unread === undefined);
    return shared.text().slice(0, 8);
  });
  expect(text).toBe("newer 01");
});

test("a look does not bring back what a save replaced while it read", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const file = await rdlit.fileOnDisk("raced.rdl", "disk");
    const document = await rdlit.open(file);
    const read = rdlit.gate.holdFileText();
    document.look();
    await read.reached;
    document.insert(0, "mine ");
    const { outcome } = await document.save();
    read.release();
    await new Promise((resolve) => setTimeout(resolve, 200));
    const { edited, conflict } = document.view();
    return { outcome, edited, conflict, text: document.text() };
  });
  expect(result).toEqual({
    outcome: "written",
    edited: false,
    conflict: undefined,
    text: "mine disk",
  });
});

test("a look goes again if another program writes while it reads", async ({ page }) => {
  const text = await page.evaluate(async () => {
    const file = await rdlit.fileOnDisk("busy.rdl", "disk");
    const document = await rdlit.open(file);
    await rdlit.writeOutside(file, "newer");
    const read = rdlit.gate.holdFileText();
    document.look();
    await read.reached;
    await rdlit.writeOutside(file, "the newest");
    read.release();
    await rdlit.until(document, () => document.text() !== "disk");
    return document.text();
  });
  expect(text).toBe("the newest");
});

for (const [error, edit] of [
  ["NotFoundError", "mine "],
  ["NotFoundError", ""],
  ["NotAllowedError", "mine "],
  ["NotReadableError", "mine "],
] as const) {
  const what = edit ? "a save" : "a save without an edit";
  test(`a look with a ${error} from before ${what} says nothing`, async ({ page }) => {
    const result = await page.evaluate(
      async ([name, typed]) => {
        const file = await rdlit.fileOnDisk("late.rdl", "disk");
        const document = await rdlit.open(file);
        await document.flush();
        const read = rdlit.gate.holdFailedRead(name);
        document.look();
        await read.reached;
        if (typed) document.insert(0, typed);
        const { outcome } = await document.save();
        const told: unknown[] = [];
        document.subscribe(({ view: { unread, edited } }) => {
          if (unread || edited) told.push({ unread, edited });
        });
        const count = rdlit.gate.countFileReads();
        read.release();
        await new Promise((resolve) => setTimeout(resolve, 200));
        const looksAgain = count() > 0;
        const { unread, edited } = document.view();
        const disk = await rdlit.textOf(file);
        return { outcome, told, looksAgain, unread, edited, disk };
      },
      [error, edit] as const,
    );
    expect(result).toEqual({
      outcome: "written",
      told: [],
      looksAgain: true,
      unread: undefined,
      edited: false,
      disk: `${edit}disk`,
    });
  });
}

test("a look that failed while a save replaced the file says nothing", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const file = await rdlit.fileOnDisk("replaced.rdl", "disk");
    const document = await rdlit.open(file);
    document.insert(0, "mine ");
    const write = rdlit.gate.holdFileClose();
    const saving = document.save();
    await write.reached;
    const read = rdlit.gate.holdFailedRead("NotFoundError");
    document.look();
    await read.reached;
    write.release();
    const { outcome } = await saving;
    read.release();
    await new Promise((resolve) => setTimeout(resolve, 200));
    const { unread, edited } = document.view();
    return { outcome, unread, edited };
  });
  expect(result).toEqual({ outcome: "written", unread: undefined, edited: false });
});

test("the browser has to ask the user before it reads a file again", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const file = await rdlit.fileOnDisk("asked.rdl", "disk");
    const { view, close } = await rdlit.open(file);
    await close();
    await rdlit.writeOutside(file, "newer");
    const answers: PermissionState[] = ["denied", "granted"];
    let state: PermissionState = "prompt";
    FileSystemHandle.prototype.queryPermission = () => Promise.resolve(state);
    FileSystemHandle.prototype.requestPermission = () => {
      state = answers.shift() ?? "granted";
      return Promise.resolve(state);
    };
    const document = await rdlit.open(view().id);
    const at = () => [document.view().unread, document.text()];
    await rdlit.until(document, ({ unread }) => unread === "denied");
    const before = at();
    await document.read();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const refused = at();
    await document.read();
    await rdlit.until(document, ({ unread }) => unread === undefined);
    return { before, refused, after: at() };
  });
  expect(result).toEqual({
    before: ["denied", "disk"],
    refused: ["denied", "disk"],
    after: [undefined, "newer"],
  });
});

test("a document whose file is gone counts as unsaved until the file is back", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const file = await rdlit.fileOnDisk("gone.rdl", "disk");
    const document = await rdlit.open(file);
    const { id } = document.view();
    await root.removeEntry("gone.rdl");
    document.look();
    await rdlit.until(document, ({ unread }) => unread === "missing");
    const { edited } = document.view();
    await document.close();
    const listed = (await rdlit.recent()).map((known) => known.edited);
    const again = await rdlit.open(id);
    const reopened = again.view().edited;
    await rdlit.fileOnDisk("gone.rdl", "disk");
    again.look();
    await rdlit.until(again, ({ unread }) => unread === undefined);
    return { edited, listed, reopened, back: again.view().edited, text: again.text() };
  });
  expect(result).toEqual({
    edited: true,
    listed: [true],
    reopened: true,
    back: false,
    text: "disk",
  });
});

test("a document goes to another file when its own is gone", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    const document = await rdlit.open(await rdlit.fileOnDisk("old.rdl", "disk"));
    await root.removeEntry("old.rdl");
    document.look();
    await rdlit.until(document, ({ unread }) => unread === "missing");
    rdlit.gate.chooseInDialog(await rdlit.fileOnDisk("next.rdl"));
    const { outcome } = await document.save("elsewhere");
    const { name, edited, unread } = document.view();
    return { outcome, name, edited, unread };
  });
  expect(result).toEqual({
    outcome: "written",
    name: "next.rdl",
    edited: false,
    unread: undefined,
  });
});

test("a new file without a text leaves nothing behind", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const document = await rdlit.open({ newFile: "new.rdl" });
    const { storage } = document.view();
    const flushed = await document.flush();
    const untouched = (await rdlit.recent()).length;
    document.insert(0, "text");
    await document.flush();
    return { storage, flushed, untouched, touched: (await rdlit.recent()).length };
  });
  expect(result).toEqual({
    storage: { state: "saved" },
    flushed: "ok",
    untouched: 0,
    touched: 1,
  });
});

test("a tab opens a file again only when its own save ended", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { gate } = rdlit;
    const file = await rdlit.fileOnDisk("again.rdl", "disk");
    const { view, insert, save, close } = await rdlit.open(file);
    insert(0, "mine ");
    gate.holdFileWrites();
    const saving = save();
    const opening = await gate.fileStepAt("opening");
    const closing = close();
    const ways = [rdlit.open(view().id), rdlit.open(file)];
    const isEarly = (await rdlit.soon(Promise.race(ways))) !== "late";
    opening.go();
    (await gate.fileStepAt("closed")).go();
    const { outcome } = await saving;
    await closing;
    const [first, second] = await Promise.all(ways);
    return {
      isEarly,
      outcome,
      first: first?.view().access,
      edited: first?.view().edited,
      isSame: first?.view().id === second?.view().id,
    };
  });
  expect(result).toEqual({
    isEarly: false,
    outcome: "written",
    first: "write",
    edited: false,
    isSame: true,
  });
});

test("another program that empties the file before it writes makes no conflict", async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const file = await rdlit.fileOnDisk("steps.rdl", "disk");
    const document = await rdlit.open(file);
    await document.flush();
    const told: unknown[] = [];
    // The page draws only what is left at the end of a task.
    const draw = () => {
      const { edited, conflict } = document.view();
      if (edited || conflict) told.push({ edited, conflict });
    };
    document.subscribe(() => setTimeout(draw));
    await rdlit.writeOutside(file, "");
    document.look();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await rdlit.writeOutside(file, "newer");
    await rdlit.until(document, () => document.text() === "newer");
    return told;
  });
  expect(result).toEqual([]);
});

test("a look at a file that a save as left behind holds up nothing", async ({ page }) => {
  const isQuick = await page.evaluate(async () => {
    const file = await rdlit.fileOnDisk("behind.rdl", "disk");
    const next = await rdlit.fileOnDisk("ahead.rdl", "");
    const document = await rdlit.open(file);
    await document.flush();
    const read = rdlit.gate.holdFileText();
    document.look();
    await read.reached;
    globalThis.showSaveFilePicker = () => Promise.resolve(next);
    await document.save("elsewhere");
    rdlit.gate.stopDisk("behind.rdl");
    read.release();
    await new Promise((resolve) => setTimeout(resolve, 100));
    document.insert(0, "mine ");
    const start = performance.now();
    await document.save();
    return performance.now() - start < 1000;
  });
  expect(isQuick).toBe(true);
});

test("an empty text is saved once its file is empty too", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const file = await rdlit.fileOnDisk("empty.rdl", "text");
    const document = await rdlit.open(file);
    document.edit([{ from: 0, to: 4, insert: "" }]);
    const { edited } = document.view();
    await rdlit.writeOutside(file, "");
    document.look();
    await rdlit.until(document, (view) => !view.edited);
    const { conflict } = document.view();
    return { edited, conflict, text: document.text() };
  });
  expect(result).toEqual({ edited: true, conflict: undefined, text: "" });
});

test("a choice that comes during a save counts after it", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const { gate, until, fileOnDisk, writeOutside, textOf } = rdlit;
    const file = await fileOnDisk("chosen.rdl", "disk");
    const document = await rdlit.open(file);
    document.insert(0, "mine ");
    await writeOutside(file, "theirs");
    document.look();
    await until(document, ({ conflict }) => conflict !== undefined);
    const { conflict } = document.view();
    const read = gate.holdFileText();
    const saving = document.save();
    await read.reached;
    const choosing = document.resolve([{ from: 0, to: 0, insert: "their " }], conflict);
    read.release();
    const { outcome } = await saving;
    const chosen = await choosing;
    const kept = [document.view().conflict, await textOf(file)];
    await document.save();
    return { outcome, chosen, kept, disk: await textOf(file) };
  });
  expect(result).toEqual({
    outcome: "Conflict",
    chosen: "ok",
    kept: [undefined, "theirs"],
    disk: "their mine disk",
  });
});
