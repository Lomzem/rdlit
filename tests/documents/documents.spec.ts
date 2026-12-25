import { expect } from "@playwright/test";
import { ready, test } from "./fixture.ts";

const FILES = {
  LF: "reg a {\n  field f;\n};\n",
  CRLF: "reg a {\r\n  field f;\r\n};\r\n",
  "mixed line endings": "reg a {\n  field f;\r\n\r};\r\n",
  BOM: "\uFEFFreg a {\n  field f;\n};\n",
  "no final newline": "reg a {\n  field é😀f;\n};",
};
for (const [name, content] of Object.entries(FILES)) {
  test(`one edit changes no other byte: ${name}`, async ({ page }) => {
    const result = await page.evaluate(async (original) => {
      const handle = await rdlit.fileOnDisk("map.rdl", original);
      const first = await rdlit.open(handle);
      first.insert(first.text().indexOf("field"), "NEW ");
      await first.close();
      const again = await rdlit.open(handle);
      const { outcome } = await again.save();
      return { outcome, bytes: Array.from(await rdlit.bytesOf(handle)), base: again.base() };
    }, content);

    const expected = content.replace("field", "NEW field");
    expect(result.outcome).toBe("written");
    expect(result.bytes).toEqual(Array.from(new TextEncoder().encode(expected)));
    expect(result.base).toBe(expected.replace("\uFEFF", ""));
  });
}

test("a file that is not UTF-8 is refused and stays as it is", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const handle = await rdlit.fileOnDisk("latin1.rdl", new Uint8Array([0x61, 0xe9, 0x62]));
    const outcome = await rdlit.openOutcome(handle);
    return { outcome, bytes: Array.from(await rdlit.bytesOf(handle)), all: await rdlit.recent() };
  });
  expect(result).toEqual({ outcome: "FileError:not-utf8", bytes: [0x61, 0xe9, 0x62], all: [] });
});

test("half of a surrogate pair is kept but never written to a file", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const handle = await rdlit.fileOnDisk("half.rdl", "ab");
    const document = await rdlit.open(handle);
    document.insert(1, "\uD83D");
    const saved = await document.save();
    await document.close();
    const again = await rdlit.open(handle);
    const kept = again.text() === "a\uD83Db";
    again.insert(2, "\uDE00");
    const whole = await again.save();
    return {
      saved: saved.outcome,
      kept,
      whole: whole.outcome,
      disk: new TextDecoder().decode(await rdlit.bytesOf(handle)),
    };
  });
  expect(result).toMatchObject({
    saved: "FileError:not-encodable",
    kept: true,
    whole: "written",
    disk: "a😀b",
  });
});

for (const seed of [1, 2, 3, 4]) {
  test(`generated edits agree with plain strings, seed ${seed}`, async ({ page }) => {
    const mismatch = await page.evaluate(async (start) => {
      const EDITS = 400;
      const PIECES = ["", "x", "\r\n", "\r", "\n", "😀", "\uD83D", "\uDE00", "é", "ab\r\ncd"];
      const HUGE = "huge ".repeat(900_000);
      // The huge edit makes a new snapshot, which then holds three undone steps.
      const PLAN = ["huge", "undo", "undo", "undo", "reopen", "redo", "redo", "redo", "undo"];
      const below = rdlit.randomFrom(start);
      const original = "line\r\n😀 of text\n".repeat(9000);
      let document = await rdlit.open(new File([original], "generated.rdl"));
      const { id } = document.view();

      // The oracle: every state as a plain string with the number of the edit that made it.
      interface State {
        readonly text: string;
        readonly made: number;
      }
      let now: State = { text: original, made: 0 };
      let undo: State[] = [];
      let redo: State[] = [];
      let group: string | undefined;
      let revision = 0;
      let follower = original;
      const follow = () =>
        document.subscribe(({ changes }) => {
          for (const { from, to, insert } of changes) {
            follower = follower.slice(0, from) + insert + follower.slice(to);
          }
        });
      const travel = (from: State[], to: State[]) => {
        const next = from.pop();
        if (next === undefined) return;
        to.push(now);
        now = next;
        group = undefined;
        revision += 1;
      };
      const edit = (from: number, to: number, insert: string, next?: string) => {
        document.edit([{ from, to, insert }], next);
        const text = now.text.slice(0, from) + insert + now.text.slice(to);
        if (text === now.text) return;
        if (next === undefined || next !== group) undo.push(now);
        revision += 1;
        now = { text, made: revision };
        redo = [];
        group = next;
      };
      const generated = (choice: number) => {
        const { length } = now.text;
        const near = Math.min(length, 65_536 * below(4) + below(12));
        const from = choice < 80 ? near : below(length + 1);
        const to = Math.min(length, from + (choice < 40 ? below(40) : 0));
        const insert =
          choice === 99 ? "long ".repeat(30_000) : (PIECES[below(PIECES.length)] ?? "");
        edit(from, to, insert, below(3) === 0 ? `group ${below(2)}` : undefined);
      };
      const reopen = async () => {
        await document.close();
        document = await rdlit.open(id);
        follow();
      };
      const step = async (choice: number, planned?: string) => {
        if (planned === "huge") edit(0, 0, HUGE);
        else if (planned === "undo" || (!planned && choice < 12)) {
          document.undo();
          travel(undo, redo);
        } else if (planned === "redo" || (!planned && choice < 20)) {
          document.redo();
          travel(redo, undo);
        } else if (planned === "reopen" || choice < 22) await reopen();
        else generated(choice);
      };
      const difference = () => {
        const view = document.view();
        if (document.text() !== now.text) return "text";
        if (follower !== now.text) return "changes";
        if (view.revision !== revision) return "revision";
        if (view.edited !== (now.made !== 0)) return "edited";
        if (view.canUndo !== undo.length > 0 || view.canRedo !== redo.length > 0) return "steps";
        return "";
      };

      follow();
      for (let count = 0; count < EDITS; count += 1) {
        await step(below(100), PLAN[count - 160]);
        const found = difference();
        if (found) return `${found} after step ${count}`;
        if (count % 50 !== 0) continue;
        await document.flush();
        if (document.view().storedRevision !== revision) return `stored after step ${count}`;
      }
      await reopen();
      if (document.base() !== original) return "base after reopening";
      while (undo.length > 0) {
        document.undo();
        travel(undo, redo);
        const found = difference();
        if (found) return `${found} with ${undo.length} steps left`;
      }
      return "";
    }, seed);
    expect(mismatch).toBe("");
  });
}

test("many small deletions in a large file keep only what they removed", async ({
  page,
  browserName,
}) => {
  test.skip(browserName !== "chromium", "Only Chromium tells how much memory a page uses.");
  const client = await page.context().newCDPSession(page);
  const usedMebibytes = async () => {
    await client.send("HeapProfiler.collectGarbage");
    return (await client.send("Runtime.getHeapUsage")).usedSize / 1024 ** 2;
  };
  await page.evaluate(async () => {
    globalThis.shared = await rdlit.open(new File(["0123456789abcdef".repeat(320_000)], "5.rdl"));
  });
  const before = await usedMebibytes();
  await page.evaluate(async () => {
    for (let count = 0; count < 2000; count += 1) {
      const from = (count * 65_537) % 5_000_000;
      shared.edit([{ from, to: from + 20, insert: "" }]);
      if (count % 500 === 0) await shared.flush();
    }
    await shared.flush();
  });
  // Each deletion kept its whole page of 64 KiB before, which is 125 MiB.
  expect((await usedMebibytes()) - before).toBeLessThan(40);
});

test("several changes in one edit apply in order and are one undo step", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const document = await rdlit.open(new File(["one two"], "order.rdl"));
    document.edit([
      { from: 0, to: 3, insert: "1" },
      { from: 2, to: 5, insert: "2" },
    ]);
    const text = document.text();
    const refused = document.edit([
      { from: 0, to: 1, insert: "x" },
      { from: 0, to: 99, insert: "" },
    ]);
    const kept = document.text();
    document.undo();
    return { text, refused, kept, undone: document.text() };
  });
  expect(result).toEqual({ text: "1 2", refused: "OutOfRange", kept: "1 2", undone: "one two" });
});

test("old undo steps go, and the newest 10,000 stay with the base", async ({ page }) => {
  test.setTimeout(60_000);
  const result = await page.evaluate(async () => {
    const document = await rdlit.open(new File(["base"], "long.rdl"));
    for (let edit = 0; edit < 11_000; edit += 1) document.insert(0, "x");
    const { id } = document.view();
    await document.close();
    const again = await rdlit.open(id);
    let steps = 0;
    for (; again.view().canUndo; steps += 1) again.undo();
    // The first edits have no undo step any more, but the file still has none of them.
    const { edited } = again.view();
    return { steps, left: again.text(), base: again.base(), edited };
  });
  expect(result).toEqual({
    steps: 10_000,
    left: `${"x".repeat(1000)}base`,
    base: "base",
    edited: true,
  });
});

test("a reload keeps the edits, the undo steps, and the write access", async ({ page }) => {
  const id = await page.evaluate(async () => {
    const document = await rdlit.open({ newFile: "reload.rdl" });
    document.insert(0, "0");
    await document.flush();
    return document.view().id;
  });
  for (let round = 1; round <= 10; round += 1) {
    await ready(page);
    const result = await page.evaluate(
      async ([known, count]) => {
        const document = await rdlit.open(known);
        const { access } = document.view();
        const before = document.text();
        document.undo();
        document.redo();
        document.insert(before.length, String(count % 10));
        await document.flush();
        return { access, before };
      },
      [id, round] as const,
    );
    expect(result).toEqual({ access: "write", before: "0123456789".slice(0, round) });
  }
});

test("a second tab reads along and takes over", async ({ page, context }) => {
  const other = await ready(await context.newPage());
  const id = await page.evaluate(async () => {
    const document = await rdlit.open(new File(["shared\n"], "shared.rdl"));
    globalThis.shared = document;
    return document.view().id;
  });
  await other.evaluate(async (known) => {
    globalThis.shared = await rdlit.open(known);
    globalThis.followed = shared.text();
    shared.subscribe(({ changes }) => {
      for (const { from, to, insert } of changes) {
        followed = followed.slice(0, from) + insert + followed.slice(to);
      }
    });
  }, id);
  await page.evaluate(() => {
    for (const letter of "abc") shared.insert(0, letter);
    shared.undo();
  });
  await expect.poll(() => other.evaluate(() => followed)).toBe("bashared\n");
  expect(await other.evaluate(() => shared.insert(0, "no"))).toBe("ReadOnly");

  await page.evaluate(() => shared.insert(0, "last "));
  expect(await other.evaluate(() => shared.takeOver())).toBe("ok");
  expect(await other.evaluate(() => shared.text())).toBe("last bashared\n");
  expect(await page.evaluate(() => shared.insert(0, "no"))).toBe("ReadOnly");
  expect(await other.evaluate(() => [shared.undo(), shared.text()])).toEqual(["ok", "bashared\n"]);
  await expect.poll(() => page.evaluate(() => shared.text())).toBe("bashared\n");

  await other.close();
  expect(await page.evaluate(() => shared.takeOver())).toBe("ok");
  expect(await page.evaluate(() => shared.view().access)).toBe("write");
});

test("a reading tab takes over at once when no tab writes", async ({ page, context }) => {
  const other = await ready(await context.newPage());
  const id = await other.evaluate(async () => {
    globalThis.shared = await rdlit.open(new File(["text"], "left.rdl"));
    return shared.view().id;
  });
  await page.evaluate(async (known) => {
    globalThis.shared = await rdlit.open(known);
  }, id);
  await other.evaluate(async () => {
    shared.insert(0, "last ");
    await shared.close();
  });
  const result = await page.evaluate(async () => {
    const start = performance.now();
    const outcome = await shared.takeOver();
    const took = performance.now() - start;
    return { outcome, took, text: shared.text(), edited: shared.insert(0, "a ") };
  });
  expect(result).toMatchObject({
    outcome: "ok",
    text: "last text",
    edited: "ok",
  });
  // A writer that does not answer takes 5 seconds.
  expect(result.took).toBeLessThan(1000);
});

test("two tabs that open one file at once share one document", async ({ page, context }) => {
  const other = await ready(await context.newPage());
  await page.evaluate(async () => {
    await rdlit.fileOnDisk("once.rdl", "text");
  });
  const views = await Promise.all(
    [page, other].map((tab) =>
      tab.evaluate(async () => (await rdlit.open(await rdlit.fileOnDisk("once.rdl"))).view()),
    ),
  );
  expect(new Set(views.map(({ id }) => id)).size).toBe(1);
  expect(views.map(({ access }) => access).toSorted()).toEqual(["read", "write"]);
});

test("a file without a handle resumes by its name and content together", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const files = [
      ["text", "a.rdl"],
      ["text", "a.rdl"],
      ["changed", "a.rdl"],
      ["text", "b.rdl"],
    ] as const;
    const texts: string[] = [];
    for (const [content, name] of files) {
      const document = await rdlit.open(new File([content], name));
      texts.push(document.text());
      document.insert(0, "edited ");
      await document.close();
    }
    return { texts, documents: (await rdlit.recent()).length };
  });
  expect(result).toEqual({ texts: ["text", "edited text", "changed", "text"], documents: 3 });
});

test("an unedited document takes a change on disk, and undo brings the old text back", async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const handle = await rdlit.fileOnDisk("adopt.rdl", "one\ntwo\n");
    await (await rdlit.open(handle)).close();
    await rdlit.writeOutside(handle, "one\n2\n");
    const document = await rdlit.open(handle);
    await rdlit.until(document, () => document.base() === "one\n2\n");
    const opened = { text: document.text(), base: document.base(), view: document.view().edited };
    document.undo();
    return { opened, undone: document.text(), edited: document.view().edited };
  });
  expect(result).toEqual({
    opened: { text: "one\n2\n", base: "one\n2\n", view: false },
    undone: "one\ntwo\n",
    edited: true,
  });
});

test("a save over another program's text gives both texts, and overwrites only after consent", async ({
  page,
}) => {
  const result = await page.evaluate(async () => {
    const handle = await rdlit.fileOnDisk("conflict.rdl", "base");
    const disk = async () => new TextDecoder().decode(await rdlit.bytesOf(handle));
    const document = await rdlit.open(handle);
    document.insert(0, "my ");
    await rdlit.writeOutside(handle, "their");
    const { conflict } = await document.save();
    const refused = { theirs: conflict?.theirs, disk: await disk() };
    const { outcome } = await document.save(conflict);
    return { refused, outcome, disk: await disk(), base: document.base() };
  });
  expect(result).toEqual({
    refused: { theirs: "their", disk: "their" },
    outcome: "written",
    disk: "my base",
    base: "my base",
  });
});

const UNUSABLE = {
  missing: "FileError:missing",
  "no longer UTF-8": "FileError:not-utf8",
  denied: "FileError:denied",
};
for (const [state, refusal] of Object.entries(UNUSABLE)) {
  test(`a text goes to another file when its file is ${state}`, async ({ page }) => {
    const result = await page.evaluate(async (how) => {
      const handle = await rdlit.fileOnDisk("old.rdl", "\uFEFFtext\r\n");
      if (how === "denied") {
        FileSystemFileHandle.prototype.requestPermission = () => Promise.resolve("denied");
      }
      const document = await rdlit.open(handle);
      document.insert(0, "NEW ");
      if (how === "missing") {
        await (await navigator.storage.getDirectory()).removeEntry("old.rdl");
      }
      if (how === "no longer UTF-8") await rdlit.writeOutside(handle, new Uint8Array([0xe9]));
      const { outcome: refused } = await document.save();

      const target = await rdlit.fileOnDisk("new.rdl", new Uint8Array([0xe9, 0xe9]));
      rdlit.gate.chooseInDialog(target);
      const { outcome } = await document.save("elsewhere");
      const { name, edited, id } = document.view();
      const bytes = Array.from(await rdlit.bytesOf(target));
      await document.close();
      const again = await rdlit.open(target);
      const resumed = again.view().id === id;
      return { refused, outcome, name, edited, bytes, base: again.base(), resumed };
    }, state);
    expect(result).toEqual({
      refused: refusal,
      outcome: "written",
      name: "new.rdl",
      edited: false,
      bytes: Array.from(new TextEncoder().encode("\uFEFFNEW text\r\n")),
      base: "NEW text\r\n",
      resumed: true,
    });
  });
}

test("a reading tab shows the new file name after a save elsewhere", async ({ page, context }) => {
  const other = await ready(await context.newPage());
  const id = await page.evaluate(async () => {
    globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("old.rdl", "text"));
    return shared.view().id;
  });
  await other.evaluate(async (known) => {
    globalThis.shared = await rdlit.open(known);
  }, id);
  await page.evaluate(async () => {
    rdlit.gate.chooseInDialog(await rdlit.fileOnDisk("new.rdl"));
    await shared.save("elsewhere");
  });
  await expect.poll(() => other.evaluate(() => shared.view().name)).toBe("new.rdl");
});

test("a document that closed can open and go away in the same moment", async ({ page }) => {
  const results = await page.evaluate(async () => {
    const source = await rdlit.fileOnDisk("again.rdl", "text");
    return [
      await rdlit.closeThenReopenThenRemove(source),
      await rdlit.closeThenReopenThenRemove(new File(["text"], "copy.rdl")),
    ];
  });
  expect(results).toEqual(Array.from({ length: 2 }, () => ({ access: "write", removed: "ok" })));
});

test("the newest document comes first, and a removed one is gone", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const first = await rdlit.open(new File(["1"], "first.rdl"));
    const { id } = first.view();
    await first.close();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await rdlit.open(new File(["2"], "second.rdl"));
    const names = (await rdlit.recent()).map(({ name }) => name);
    const inUse = await rdlit.remove(second.view().id);
    const removed = await rdlit.remove(id);
    const left = (await rdlit.recent()).map(({ name }) => name);
    return { names, inUse, removed, left, reopened: await rdlit.openOutcome(id) };
  });
  expect(result).toEqual({
    names: ["second.rdl", "first.rdl"],
    inUse: "InUse",
    removed: "ok",
    left: ["second.rdl"],
    reopened: "NotFound",
  });
});

test("a document that lost its file comes right after the one that took it", async ({ page }) => {
  const names = await page.evaluate(async () => {
    const taking = await rdlit.open(await rdlit.fileOnDisk("taking.rdl", "A"));
    const file = await rdlit.fileOnDisk("taken.rdl", "B");
    const others = [new File(["1"], "between.rdl"), new File(["2"], "newest.rdl")] as const;
    for (const source of [others[0], file, others[1]]) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      const document = await rdlit.open(source);
      await document.close();
    }
    const [newest, losing] = await rdlit.recent();
    rdlit.gate.chooseInDialog(file);
    await taking.save("elsewhere");
    await taking.flush();
    const after = (await rdlit.recent()).map(({ id }) => id);
    return {
      isNewestFirst: after[0] === newest?.id,
      distance: after.indexOf(losing?.id ?? taking.view().id) - after.indexOf(taking.view().id),
    };
  });
  expect(names).toEqual({ isNewestFirst: true, distance: 1 });
});

test("a browser without file handles picks with an input and saves a download", async ({
  page,
}) => {
  await page.evaluate(() => {
    Reflect.deleteProperty(globalThis, "showOpenFilePicker");
    Reflect.deleteProperty(globalThis, "showSaveFilePicker");
  });
  const chooser = page.waitForEvent("filechooser");
  const opened = page.evaluate(async () => {
    const source = await rdlit.pick();
    globalThis.shared = await rdlit.open(source);
    shared.insert(0, "NEW ");
    return shared.view().name;
  });
  await (
    await chooser
  ).setFiles({
    name: "picked.rdl",
    mimeType: "text/plain",
    buffer: Buffer.from("\uFEFFtext\r\n"),
  });
  expect(await opened).toBe("picked.rdl");

  const download = page.waitForEvent("download");
  const saved = page.evaluate(async () => ({
    outcome: (await shared.save()).outcome,
    base: shared.base(),
    edited: shared.view().edited,
  }));
  const chunks = await (await (await download).createReadStream()).toArray();
  expect((await download).suggestedFilename()).toBe("picked.rdl");
  expect(Buffer.concat(chunks).toString()).toBe("\uFEFFNEW text\r\n");
  expect(await saved).toEqual({ outcome: "downloaded", base: "text\r\n", edited: true });
});

test("a download counts as saved only when the user opens it", async ({ page }) => {
  await page.evaluate(() => Reflect.deleteProperty(globalThis, "showSaveFilePicker"));
  const download = page.waitForEvent("download");
  await page.evaluate(async () => {
    globalThis.shared = await rdlit.open(new File(["text"], "chip.rdl"));
    shared.insert(0, "NEW ");
    await shared.save();
    await shared.close();
  });
  await download;
  const reopen = (text: string) =>
    page.evaluate(async (content) => {
      const document = await rdlit.open(new File([content], "chip.rdl"));
      const { edited, storage } = document.view();
      const { id } = shared.view();
      const reopened = { isSame: document.view().id === id, text: document.text(), edited };
      await document.close();
      return { ...reopened, storage: storage.state };
    }, text);
  expect(await reopen("text")).toMatchObject({ isSame: true, text: "NEW text", edited: true });
  expect(await reopen("NEW text")).toMatchObject({ isSame: true, text: "NEW text", edited: false });
  // Storage has it too.
  expect(await reopen("NEW text")).toMatchObject({ isSame: true, edited: false, storage: "saved" });
});

test("the browser is asked once to keep the storage, after the first edit", async ({ page }) => {
  const asked = await page.evaluate(async () => {
    let calls = 0;
    const firstCall = new Promise<void>((resolve) => {
      navigator.storage.persist = () => {
        calls += 1;
        resolve();
        return new Promise(() => undefined);
      };
    });
    const document = await rdlit.open({ newFile: "persist.rdl" });
    const before = calls;
    document.insert(0, "a");
    await firstCall;
    document.insert(1, "b");
    await document.flush();
    await document.close();
    return { before, calls };
  });
  expect(asked).toEqual({ before: 0, calls: 1 });
});

test("one group stays one undo step across a snapshot and a reload", async ({ page }) => {
  const id = await page.evaluate(async () => {
    const document = await rdlit.open(new File(["text"], "group.rdl"));
    document.insert(0, "alone ");
    // More edits than the journal holds before it becomes a snapshot.
    for (let edit = 0; edit < 600; edit += 1) document.insert(edit % 2 ? 0 : 6, "g", "group");
    await document.close();
    return document.view().id;
  });
  await ready(page);
  const result = await page.evaluate(async (known) => {
    const document = await rdlit.open(known);
    document.insert(0, "last ", "group");
    const grouped = document.text();
    document.undo();
    const once = document.text();
    document.redo();
    const isSame = document.text() === grouped;
    document.undo();
    document.undo();
    return { once, isSame, twice: document.text(), canUndo: document.view().canUndo };
  }, id);
  expect(result).toEqual({ once: "alone text", isSame: true, twice: "text", canUndo: false });
});
