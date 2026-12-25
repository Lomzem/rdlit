import { expect, type Page } from "@playwright/test";
import { ready, test } from "./fixture.ts";

const ACTIONS =
  "open open copy known known edit edit edit edit undo flush flush save saveAs saveAs take take close close outside loseStorage findStorage findStorage".split(
    " ",
  );
const FILES = ["one.rdl", "two.rdl"];

/**
 * Does something with one of the open documents of a tab, and does not wait for a late end. The
 * user can type into every document in the meantime.
 */
function act(tab: Page, action: string, number: number) {
  return tab.evaluate(
    async ([what, chosen, name]) => {
      const { gate } = rdlit;
      globalThis.opened ??= [];
      globalThis.running ??= [];
      globalThis.typing ??= [];
      const document = opened[chosen % Math.max(1, opened.length)];
      const file = await rdlit.fileOnDisk(name);
      gate.chooseInDialog(file);
      if (chosen % 3 === 0) {
        for (const delay of [0, 5, 20]) {
          setTimeout(() => typing.push(rdlit.typeAndFlush(opened)), delay);
        }
      }
      const sources = { open: file, copy: new File([name], name) };
      if (opened.length < 3 && (what === "open" || what === "copy")) {
        opened = [...opened, await rdlit.open(sources[what])];
      }
      if (what === "known") {
        const known = await rdlit.recent().catch(() => []);
        const { id } = known[chosen % Math.max(1, known.length)] ?? {};
        const isThere = id && opened.length < 3 && (await rdlit.openOutcome(id)) === "ok";
        if (isThere) opened = [...opened, await rdlit.open(id)];
      }
      if (what === "outside") await rdlit.writeOutside(file, `outside ${chosen}`);
      if (what.endsWith("Storage")) gate.loseStorage(what === "loseStorage");
      if (what === "edit") document?.insert(chosen % (document.text().length + 1), `<${chosen}>`);
      if (what === "undo") document?.undo();
      if (what === "flush") running.push(document?.flush());
      if (what === "save") running.push(document?.save());
      if (what === "saveAs") running.push(document?.save("elsewhere"));
      if (what === "take") running.push(document?.takeOver());
      if (what === "close") running.push(document?.close());
    },
    [action, number, FILES[number % 2] ?? ""] as const,
  );
}

/**
 * Types while the documents are stored, closes them, and returns the last views with the edits that
 * a successful flush left out.
 */
function finish(tab: Page) {
  return tab.evaluate(async () => {
    rdlit.gate.loseStorage(false);
    for (const _ of [1, 2, 3]) {
      typing.push(rdlit.typeAndFlush(opened));
      await new Promise((resolve) => setTimeout(resolve, 7));
    }
    const unstored = (await Promise.all(typing)).flat();
    await Promise.all(running);
    await Promise.all(opened.map((document) => document.flush()));
    const isWriter = opened.map((document) => document.view().access === "write");
    for (const document of opened) document.insert(0, "<last>");
    await Promise.all(opened.map((document) => document.close()));
    const views = opened.map((document, index) => {
      const { id, revision, storage, edited } = document.view();
      const mustBeSaved = isWriter[index] === true;
      return { id, revision, edited, mustBeSaved, storage: storage.state, text: document.text() };
    });
    return { views, unstored };
  });
}

for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) {
  test(`two tabs with two files keep every text and one owner, seed ${seed}`, async ({ page }) => {
    const other = await ready(await page.context().newPage());
    await page.evaluate(async (names) => {
      for (const name of names) await rdlit.fileOnDisk(name, name);
    }, FILES);
    let state = seed * 7919;
    const below = (limit: number) => {
      state = (state * 48_271) % 2_147_483_647;
      return state % limit;
    };
    const told: string[] = [];
    for (const tab of [page, other]) {
      await tab.evaluate(
        (isAway) => {
          rdlit.gate.slowTransactions(15);
          if (isAway) rdlit.gate.loseStorage(true);
        },
        seed % 3 === 0,
      );
    }
    for (let count = 0; count < 45; count += 1) {
      const [tab, action, number] = [below(2), ACTIONS[below(ACTIONS.length)] ?? "", below(100)];
      told.push(`${tab} ${action} ${number}`);
      await act(tab === 0 ? page : other, action, number);
    }
    const ends = [await finish(page), await finish(other)];
    expect(
      ends.flatMap(({ unstored }) => unstored),
      told.join(", "),
    ).toEqual([]);
    const views = ends.flatMap((end) => end.views);
    const lost = await page.evaluate(async (last) => {
      const problems: string[] = [];
      for (const { mustBeSaved, storage, text } of last) {
        if (mustBeSaved && storage !== "saved") problems.push(`${text} is ${storage}`);
      }
      // Without an edit, a document can give way to an older one of its file.
      const saved = last.filter(({ storage, revision }) => storage === "saved" && revision > 0);
      const newest = new Map(
        saved
          .toSorted((left, right) => left.revision - right.revision)
          .map((view) => [view.id, view]),
      );
      for (const { id, text, edited, mustBeSaved } of newest.values()) {
        if ((await rdlit.openOutcome(id)) === "NotFound") {
          // The text of another program is not an edit either.
          if (edited || mustBeSaved) problems.push(`${text} is gone`);
          continue;
        }
        const reopened = await rdlit.open(id);
        // Opening can add one step, which takes the text of another program.
        const now = reopened.text();
        reopened.undo();
        if (now !== text && reopened.text() !== text) problems.push(`${text} became ${now}`);
        await reopened.close();
      }
      return problems;
    }, views);
    expect(lost, told.join(", ")).toEqual([]);
    const owners = await page.evaluate((names) => rdlit.gate.ownersOf(names), FILES);
    expect(Math.max(...owners), told.join(", ")).toBeLessThanOrEqual(1);
    await expect.poll(() => page.evaluate(() => rdlit.gate.countLocks())).toBe(0);
  });
}
