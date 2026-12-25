import { expect, type Page } from "@playwright/test";
import { ready, test } from "./fixture.ts";

/** Opens one document to write in `page` and to read in the returned page. */
async function openTwice(page: Page) {
  const reader = await ready(await page.context().newPage());
  const id = await page.evaluate(async () => {
    globalThis.shared = await rdlit.open(new File(["text"], "twice.rdl"));
    return shared.view().id;
  });
  await reader.evaluate(async (known) => {
    globalThis.shared = await rdlit.open(known);
  }, id);
  return { reader, id };
}

test("closing one document keeps the question about another", async ({ page }) => {
  await page.evaluate(async () => {
    const other = await rdlit.open(new File(["two"], "two.rdl"));
    globalThis.shared = await rdlit.open(new File(["one"], "one.rdl"));
    await other.flush();
    rdlit.gate.holdTransactions();
    shared.insert(0, "unstored ");
    await other.close();
  });
  // The browser asks only after the user did something on the page.
  await page.mouse.click(10, 10);
  const question = page.waitForEvent("dialog", { timeout: 5000 });
  void page.close({ runBeforeUnload: true });
  const dialog = await question;
  expect(dialog.type()).toBe("beforeunload");
  await dialog.accept();
});

test("the last view of a closed document is its last state", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const stored = await rdlit.open(new File(["text"], "stored.rdl"));
    const refused = await rdlit.open(new File(["text"], "refused.rdl"));
    const seen = new Map<string, unknown>();
    for (const document of [stored, refused]) {
      document.subscribe(({ view }) => seen.set(view.id, view));
    }
    stored.insert(0, "a");
    await stored.close();
    refused.insert(0, "a");
    rdlit.gate.refuseTransactions(true);
    refused.insert(0, "b");
    await refused.close();
    return Promise.all(
      [stored, refused].map(async (document) => {
        const flushed = await document.flush();
        const { id, revision, access, storage } = document.view();
        const isLast = JSON.stringify(seen.get(id)) === JSON.stringify(document.view());
        return { revision, flushed, access, storage, isLast, late: document.insert(0, "c") };
      }),
    );
  });
  const closed = { access: "read", isLast: true, late: "ReadOnly" };
  expect(result).toEqual([
    { revision: 1, flushed: "ok", storage: { state: "saved" }, ...closed },
    {
      revision: 2,
      flushed: "StorageError:quota",
      storage: { state: "unsaved", reason: "quota" },
      ...closed,
    },
  ]);
});

test("a reading tab sees that a save made the text equal to the file", async ({ page }) => {
  const reader = await ready(await page.context().newPage());
  const id = await page.evaluate(async () => {
    globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("same.rdl", "text"));
    shared.insert(4, "!");
    shared.edit([{ from: 4, to: 5, insert: "" }]);
    await shared.flush();
    return shared.view().id;
  });
  const before = await reader.evaluate(async (known) => {
    globalThis.shared = await rdlit.open(known);
    return shared.view().edited;
  }, id);
  expect(before).toBe(true);
  await page.evaluate(() => shared.save());
  await expect.poll(() => reader.evaluate(() => shared.view().edited)).toBe(false);
});

test("many edits that storage refuses do not slow the page down", async ({ page }) => {
  const took = await page.evaluate(async () => {
    const document = await rdlit.open(new File(["text"], "many.rdl"));
    rdlit.gate.holdTransactions();
    const start = performance.now();
    for (let edit = 0; edit < 100_000; edit += 1) document.insert(0, "x");
    const single = performance.now() - start;
    for (let edit = 0; edit < 20_000; edit += 1) {
      document.insert(edit % 2 === 0 ? 0 : document.view().revision, "y", "one group");
    }
    const grouped = performance.now() - start - single;
    document.undo();
    return { single, grouped, left: document.text().length };
  });
  expect(took.left).toBe(100_004);
  // Copying the queue for each edit took about 30 seconds.
  expect(took.single).toBeLessThan(5000);
  expect(took.grouped).toBeLessThan(5000);
});

test("an old refusal does not end a new attempt to take over", async ({ page }) => {
  const { reader } = await openTwice(page);
  const refuse = () => page.evaluate(async () => (await rdlit.gate.nextTransaction()).refuse());
  await page.evaluate(() => {
    rdlit.gate.holdTransactions();
    shared.insert(0, "a ");
  });
  const first = reader.evaluate(() => shared.takeOver());
  // The reading tab asks again and again in this time.
  await page.waitForTimeout(700);
  // The first transaction is older than the attempt, and the second one belongs to it.
  await refuse();
  await refuse();
  expect(await first).toBe("TakeOverRefused:quota");

  await page.evaluate(async () => {
    await rdlit.gate.nextTransaction();
  });
  const second = reader.evaluate(() => shared.takeOver());
  await page.waitForTimeout(100);
  await refuse();
  await page.evaluate(() => rdlit.gate.commitAll());
  expect(await second).toBe("ok");
  expect(await reader.evaluate(() => shared.text())).toBe("a text");
});

for (const busy of ["saves", "stores"]) {
  test(`a writer that ${busy} does not let go for a tab that stopped waiting`, async ({ page }) => {
    const reader = await ready(await page.context().newPage());
    const id = await page.evaluate(async () => {
      globalThis.shared = await rdlit.open(await rdlit.fileOnDisk("busy.rdl", "text"));
      shared.insert(0, "a ");
      await shared.flush();
      return shared.view().id;
    });
    await reader.evaluate(async (known) => {
      globalThis.shared = await rdlit.open(known);
    }, id);
    await page.evaluate(async (what) => {
      if (what === "stores") {
        rdlit.gate.holdTransactions();
        shared.insert(0, "b ");
        await rdlit.gate.nextTransaction();
      } else {
        rdlit.gate.holdFileWrites();
        running = [shared.save()];
        await rdlit.gate.fileStepAt("opening");
      }
    }, busy);
    const isAwaited = () =>
      page.evaluate(
        async (known) => (await rdlit.gate.awaitedLocks()).includes(`rdlit:write:${known}`),
        id,
      );
    void reader.evaluate(() => shared.takeOver()).catch(() => undefined);
    await expect.poll(isAwaited).toBe(true);
    if (busy === "stores") {
      await expect.poll(() => page.evaluate(() => shared.view().access)).toBe("read");
    }
    await reader.close();
    await expect.poll(isAwaited).toBe(false);
    await page.evaluate(async (what) => {
      if (what === "stores") rdlit.gate.commitAll();
      else {
        rdlit.gate.heldFileStep()?.go();
        (await rdlit.gate.fileStepAt("closed")).go();
        await Promise.all(running);
      }
    }, busy);
    await expect.poll(() => page.evaluate(() => shared.view().access)).toBe("write");
    expect(await page.evaluate(() => shared.insert(0, "c "))).toBe("ok");
  });
}

test("a hand-over includes the edits that are not stored yet", async ({ page }) => {
  const { reader } = await openTwice(page);
  await page.evaluate(async () => {
    rdlit.gate.holdTransactions();
    shared.insert(0, "1 ");
    await new Promise((resolve) => setTimeout(resolve, 50));
    shared.insert(0, "2 ");
  });
  const taking = reader.evaluate(() => shared.takeOver());
  await page.waitForTimeout(100);
  await page.evaluate(() => rdlit.gate.commitAll());
  expect(await taking).toBe("ok");
  expect(await reader.evaluate(() => shared.text())).toBe("2 1 text");
});

test("a tab that takes over has the edits that it was not told about yet", async ({ page }) => {
  const reader = await ready(await page.context().newPage());
  await reader.evaluate(() => rdlit.gate.holdNews());
  const id = await page.evaluate(async () => {
    globalThis.shared = await rdlit.open(new File(["text"], "untold.rdl"));
    return shared.view().id;
  });
  await reader.evaluate(async (known) => {
    globalThis.shared = await rdlit.open(known);
  }, id);
  await page.evaluate(async () => {
    shared.insert(0, "last ");
    await shared.flush();
  });
  const taken = await reader.evaluate(async () => {
    const before = shared.text();
    return { before, outcome: await shared.takeOver(), text: shared.text() };
  });
  expect(taken).toEqual({ before: "text", outcome: "ok", text: "last text" });
});

test("a writer keeps the document when the other tab closes during the last store", async ({
  page,
}) => {
  const { reader } = await openTwice(page);
  await page.evaluate(() => {
    rdlit.gate.holdTransactions();
    shared.insert(0, "a ");
  });
  void reader.evaluate(() => shared.takeOver()).catch(() => undefined);
  await page.evaluate(() => rdlit.until(shared, ({ access }) => access !== "write"));
  await reader.close();
  const result = await page.evaluate(async () => {
    const lock = `rdlit:write:${shared.view().id}`;
    for (;;) {
      const { pending = [] } = await navigator.locks.query();
      if (!pending.some(({ name }) => name === lock)) break;
    }
    rdlit.gate.commitAll();
    await rdlit.until(shared, ({ access }) => access === "write");
    return shared.insert(0, "b ");
  });
  expect(result).toBe("ok");
});

test("an edit inside a listener comes after the current update", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const document = await rdlit.open(new File(["ab"], "order.rdl"));
    document.subscribe(({ view }) => {
      if (view.revision === 1 && document.view().revision === 1) {
        document.edit([{ from: 0, to: document.text().length, insert: "Z" }]);
      }
    });
    let followed = document.text();
    const revisions: number[] = [];
    document.subscribe(({ view, changes }) => {
      if (changes.length > 0) revisions.push(view.revision);
      for (const { from, to, insert } of changes) {
        followed = followed.slice(0, from) + insert + followed.slice(to);
      }
    });
    document.insert(0, "PREFIX ");
    return { followed, text: document.text(), revisions };
  });
  expect(result).toEqual({ followed: "Z", text: "Z", revisions: [1, 2] });
});

test("a reading tab reads once for all news that waits", async ({ page }) => {
  const reader = await ready(await page.context().newPage());
  await reader.evaluate(() => {
    rdlit.gate.holdTransactions();
    rdlit.gate.holdNews();
  });
  const id = await page.evaluate(async () => {
    globalThis.shared = await rdlit.open(new File(["text"], "news.rdl"));
    return shared.view().id;
  });
  await reader.evaluate(async (known) => {
    globalThis.shared = await rdlit.open(known);
  }, id);
  await page.evaluate(async () => {
    for (let edit = 0; edit < 20; edit += 1) {
      shared.insert(0, "a");
      await shared.flush();
    }
  });
  const reads = await reader.evaluate(async () => {
    while (rdlit.gate.heldNews() < 20) await new Promise((resolve) => setTimeout(resolve));
    const before = rdlit.gate.endedReads();
    rdlit.gate.deliverNews();
    await rdlit.until(shared, ({ revision }) => revision === 20);
    return rdlit.gate.endedReads() - before;
  });
  expect(reads).toBeLessThanOrEqual(2);
});

test("a reading tab follows edits that a new snapshot already contains", async ({ page }) => {
  const { reader } = await openTwice(page);
  await page.evaluate(() => {
    for (let edit = 0; edit < 600; edit += 1) shared.insert(0, "x");
    return shared.flush();
  });
  await expect.poll(() => reader.evaluate(() => shared.text())).toBe(`${"x".repeat(600)}text`);
});

test("a reading tab shows that it cannot follow any more", async ({ page }) => {
  const { reader } = await openTwice(page);
  const newer = await ready(await page.context().newPage());
  await newer.evaluate(
    () =>
      new Promise((resolve) => {
        indexedDB.open("rdlit", 1000).addEventListener("success", resolve);
      }),
  );
  await expect
    .poll(() => reader.evaluate(() => shared.view().storage))
    .toEqual({ state: "stale", reason: "blocked" });
});

test("a reading tab follows again when storage is back", async ({ page }) => {
  const { reader } = await openTwice(page);
  await page.evaluate(() => shared.insert(0, "old "));
  await expect.poll(() => reader.evaluate(() => shared.view().storedRevision)).toBe(1);
  await reader.evaluate(() => rdlit.gate.loseStorage(true));
  await page.evaluate(() => shared.insert(0, "new "));
  const seen = () => reader.evaluate(() => [shared.view().storage.state, shared.text()]);
  await expect.poll(seen).toEqual(["stale", "old text"]);
  // Nothing tells whether storage still holds what this tab read.
  expect(await reader.evaluate(() => shared.view().storedRevision)).toBe(0);
  await reader.evaluate(() => rdlit.gate.loseStorage(false));
  await expect.poll(seen).toEqual(["saved", "new old text"]);
});

test("a closed reading tab does not count as free", async ({ page }) => {
  const { reader } = await openTwice(page);
  await page.evaluate(() => shared.close());
  await expect.poll(() => reader.evaluate(() => shared.view().access)).toBe("free");
  const access = await reader.evaluate(async () => {
    await shared.close();
    return shared.view().access;
  });
  expect(access).toBe("read");
});

test("a closed document cannot take over", async ({ page }) => {
  const outcome = await page.evaluate(async () => {
    const document = await rdlit.open(new File(["text"], "closed.rdl"));
    await document.close();
    return document.takeOver();
  });
  expect(outcome).toBe("TakeOverRefused:closed");
});

test("a document that another tab reads cannot be removed", async ({ page }) => {
  const { reader, id } = await openTwice(page);
  await page.evaluate(() => shared.close());
  expect(await page.evaluate((known) => rdlit.remove(known), id)).toBe("InUse");
  await reader.evaluate(() => shared.close());
  expect(await page.evaluate((known) => rdlit.remove(known), id)).toBe("ok");
  expect(await page.evaluate((known) => rdlit.openOutcome(known), id)).toBe("NotFound");
});

test("a tab that closes while it takes over leaves the document free", async ({ page }) => {
  const { id } = await openTwice(page);
  const third = await ready(await page.context().newPage());
  const result = await third.evaluate(async (known) => {
    const outcomes = new Set<string>();
    let writes = 0;
    for (let round = 0; round < 25; round += 1) {
      const document = await rdlit.open(known);
      const taking = document.takeOver();
      await new Promise((resolve) => setTimeout(resolve, round));
      await document.close();
      outcomes.add(await taking);
      if (document.view().access === "write") writes += 1;
    }
    return { writes, others: [...outcomes].filter((outcome) => outcome !== "ok") };
  }, id);
  expect(result).toEqual({ writes: 0, others: ["TakeOverRefused:closed"] });
  const access = await page.evaluate(async (known) => {
    await shared.close();
    const { held = [] } = await navigator.locks.query();
    const isTaken = held.some(({ name }) => name === `rdlit:write:${known}`);
    return { isTaken, outcome: await (await rdlit.open(known)).takeOver() };
  }, id);
  expect(access).toEqual({ isTaken: false, outcome: "ok" });
});

test("the view tells whether another tab writes", async ({ page }) => {
  const { reader } = await openTwice(page);
  const access = () => reader.evaluate(() => shared.view().access);
  expect(await access()).toBe("read");
  await page.evaluate(() => shared.close());
  await expect.poll(access).toBe("free");
  expect(await reader.evaluate(() => shared.takeOver())).toBe("ok");
  expect(await access()).toBe("write");
});

test("a tab that took a free document over never shows it as free again", async ({ page }) => {
  const { reader, id } = await openTwice(page);
  await page.evaluate(() => shared.close());
  await expect.poll(() => reader.evaluate(() => shared.view().access)).toBe("free");
  await reader.evaluate(async () => {
    await shared.takeOver();
    globalThis.running = [];
    shared.subscribe(({ view }) => running.push(view.access));
  });
  const taken = await page.evaluate(async (known) => {
    globalThis.shared = await rdlit.open(known);
    return shared.takeOver();
  }, id);
  expect(taken).toBe("ok");
  const seen = await reader.evaluate(async () => {
    await rdlit.until(shared, ({ access }) => access !== "write");
    return { access: shared.view().access, wasFree: running.includes("free") };
  });
  expect(seen).toEqual({ access: "read", wasFree: false });
});

test("a reading tab sees that its document is free after the browser refused to tell", async ({
  page,
}) => {
  const { reader } = await openTwice(page);
  await reader.evaluate(async () => {
    const query = navigator.locks.query.bind(navigator.locks);
    await new Promise<void>((resolve) => {
      navigator.locks.query = () => {
        navigator.locks.query = query;
        resolve();
        return Promise.reject(new DOMException("Refused by the test", "InvalidStateError"));
      };
    });
  });
  await page.evaluate(() => shared.close());
  await expect.poll(() => reader.evaluate(() => shared.view().access)).toBe("free");
});

test("a reading tab follows a save to a file of the same name and text", async ({ page }) => {
  const reader = await ready(await page.context().newPage());
  const names = ["one/same.rdl", "two/same.rdl"] as const;
  const id = await page.evaluate(async ([first]) => {
    globalThis.shared = await rdlit.open(await rdlit.fileOnDisk(first, "text"));
    return shared.view().id;
  }, names);
  await reader.evaluate(async (known) => {
    globalThis.shared = await rdlit.open(known);
  }, id);
  const outcome = await page.evaluate(async ([, second]) => {
    rdlit.gate.chooseInDialog(await rdlit.fileOnDisk(second, "old"));
    const saved = await shared.save("elsewhere");
    await shared.flush();
    return saved.outcome;
  }, names);
  expect(outcome).toBe("written");
  // Without storage only the memory of the reading tab knows the file.
  await page.waitForTimeout(200);
  await page.evaluate(() => shared.close());
  const disk = await reader.evaluate(async ([first, second]) => {
    await new Promise((resolve) => {
      indexedDB.deleteDatabase("rdlit").addEventListener("success", resolve);
    });
    await rdlit.until(shared, ({ storage }) => storage.state === "stale");
    await shared.takeOver();
    shared.insert(0, "new ");
    await shared.save();
    return Promise.all(
      [first, second].map(async (name) => rdlit.textOf(await rdlit.fileOnDisk(name))),
    );
  }, names);
  expect(disk).toEqual(["text", "new text"]);
});

test("after a refusal the tab does not wait for the document any more", async ({ page }) => {
  const { reader, id } = await openTwice(page);
  await page.evaluate(() => {
    rdlit.gate.refuseTransactions(true);
    shared.insert(0, "a ");
  });
  expect(await reader.evaluate(() => shared.takeOver())).toBe("TakeOverRefused:quota");
  await page.evaluate(async () => {
    rdlit.gate.refuseTransactions(false);
    await shared.close();
  });
  const third = await ready(await page.context().newPage());
  const access = await third.evaluate(async (known) => (await rdlit.open(known)).view().access, id);
  expect(access).toBe("write");
});

test("no edit counts as stored while the storage is in doubt", async ({ page }) => {
  const result = await page.evaluate(async () => {
    const document = await rdlit.open(new File(["text"], "doubt.rdl"));
    document.insert(0, "a ");
    await document.flush();
    const seen: number[] = [];
    document.subscribe(({ view }) => seen.push(view.storedRevision));
    indexedDB.deleteDatabase("rdlit");
    await rdlit.until(document, ({ storage }) => storage.state !== "saved");
    const inDoubt = seen[0];
    await rdlit.until(document, ({ storage }) => storage.state === "saved");
    return { inDoubt, after: document.view().storedRevision };
  });
  expect(result).toEqual({ inDoubt: 0, after: 1 });
});
