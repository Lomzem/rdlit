import { expect, test as base, type Page } from "@playwright/test";

const test = base.extend({
  page: async ({ page }, use) => {
    await ready(page);
    await use(page);
  },
});

async function ready(page: Page) {
  await page.goto("/");
  await page.waitForFunction(() => "rdlit" in globalThis);
  return page;
}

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
      let state = start;
      const random = (limit: number) => {
        state = (state * 48_271) % 2_147_483_647;
        return state % limit;
      };
      const original = "line\r\n😀 of text\n".repeat(9000);
      const file = new File([original], "generated.rdl");
      let document = await rdlit.open(file);
      const { id } = document.view();

      // The oracle: every state as a plain string, and the undo steps as indexes.
      let text = original;
      let undo: string[] = [];
      let redo: string[] = [];
      let group: string | undefined;
      let follower = original;
      const follow = () =>
        document.subscribe(({ changes }) => {
          for (const { from, to, insert } of changes) {
            follower = follower.slice(0, from) + insert + follower.slice(to);
          }
        });
      follow();

      for (let edit = 0; edit < EDITS; edit += 1) {
        const choice = random(100);
        if (choice < 12) {
          document.undo();
          const before = undo.pop();
          if (before !== undefined) {
            redo.push(text);
            text = before;
            group = undefined;
          }
        } else if (choice < 20) {
          document.redo();
          const after = redo.pop();
          if (after !== undefined) {
            undo.push(text);
            text = after;
            group = undefined;
          }
        } else if (choice < 21) {
          await document.close();
          document = await rdlit.open(id);
          follow();
        } else {
          const near = Math.min(text.length, 65_536 * random(4) + random(12));
          const from = choice < 80 ? near : random(text.length + 1);
          const to = Math.min(text.length, from + (choice < 40 ? random(40) : 0));
          const insert =
            choice === 99 ? "long ".repeat(30_000) : (PIECES[random(PIECES.length)] ?? "");
          const next = random(3) === 0 ? `group ${random(2)}` : undefined;
          const after = text.slice(0, from) + insert + text.slice(to);
          document.edit([{ from, to, insert }], next);
          if (after === text) continue;
          if (next === undefined || next !== group) undo.push(text);
          text = after;
          redo = [];
          group = next;
        }
        if (document.text() !== text) return `text after edit ${edit}`;
        if (follower !== text) return `changes after edit ${edit}`;
        const { canUndo, canRedo } = document.view();
        if (canUndo !== undo.length > 0 || canRedo !== redo.length > 0)
          return `steps after ${edit}`;
      }
      await document.close();
      document = await rdlit.open(id);
      if (document.text() !== text) return "text after reopening";
      if (document.base() !== original) return "base after reopening";
      while (undo.length > 0) {
        document.undo();
        if (document.text() !== undo.pop()) return `undo step ${undo.length}`;
      }
      return document.view().canUndo ? "a step too many" : "";
    }, seed);
    expect(mismatch).toBe("");
  });
}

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
    return { steps, left: again.text(), base: again.base() };
  });
  expect(result).toEqual({ steps: 10_000, left: `${"x".repeat(1000)}base`, base: "base" });
});

test("a reload keeps the edits, the undo steps, and the write access", async ({ page }) => {
  const id = await page.evaluate(async () => {
    const document = await rdlit.open({ newFile: "reload.rdl" });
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
    expect(result).toEqual({ access: "write", before: "12345678901".slice(0, round - 1) });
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
    const before = shared.view().access;
    const start = performance.now();
    const outcome = await shared.takeOver();
    const took = performance.now() - start;
    return { before, outcome, took, text: shared.text(), edited: shared.insert(0, "a ") };
  });
  expect(result).toMatchObject({
    before: "read",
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
    const refused = { mine: conflict?.mine, theirs: conflict?.theirs, disk: await disk() };
    const { outcome } = await document.save(conflict);
    return { refused, outcome, disk: await disk(), base: document.base() };
  });
  expect(result).toEqual({
    refused: { mine: "my base", theirs: "their", disk: "their" },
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

test("the newest document comes first, and a removed one is gone", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const first = await rdlit.open({ newFile: "first.rdl" });
    const { id } = first.view();
    await first.close();
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = await rdlit.open({ newFile: "second.rdl" });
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
  expect(await saved).toMatchObject({
    outcome: "downloaded",
    base: "NEW text\r\n",
    edited: false,
  });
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
