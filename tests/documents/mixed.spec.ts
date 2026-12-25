import { expect, type Page } from "@playwright/test";
import { ready, test } from "./fixture.ts";

const ACTIONS =
  "open open copy known known edit edit edit edit undo save saveAs saveAs take take close close outside loseStorage findStorage findStorage".split(
    " ",
  );
const FILES = ["one.rdl", "two.rdl"];

/** Does something with one of the open documents of a tab, and does not wait for a late end. */
function act(tab: Page, action: string, number: number) {
  return tab.evaluate(
    async ([what, chosen, name]) => {
      const { gate } = rdlit;
      globalThis.opened ??= [];
      globalThis.running ??= [];
      const document = opened[chosen % Math.max(1, opened.length)];
      const file = await rdlit.fileOnDisk(name);
      gate.chooseInDialog(file);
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
      if (what === "save") running.push(document?.save());
      if (what === "saveAs") running.push(document?.save("elsewhere"));
      if (what === "take") running.push(document?.takeOver());
      if (what === "close") running.push(document?.close());
    },
    [action, number, FILES[number % 2] ?? ""] as const,
  );
}

/** Closes every document and returns the last views. */
function finish(tab: Page) {
  return tab.evaluate(async () => {
    rdlit.gate.loseStorage(false);
    await Promise.all(opened.map((document) => document.flush()));
    await Promise.all(running);
    await Promise.all(opened.map((document) => document.close()));
    return opened.map((document) => {
      const { id, revision, storage } = document.view();
      return { id, revision, storage: storage.state, text: document.text() };
    });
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
    for (let count = 0; count < 45; count += 1) {
      const [tab, action, number] = [below(2), ACTIONS[below(ACTIONS.length)] ?? "", below(100)];
      told.push(`${tab} ${action} ${number}`);
      await act(tab === 0 ? page : other, action, number);
    }
    const views = [...(await finish(page)), ...(await finish(other))];
    const lost = await page.evaluate(async (last) => {
      const problems: string[] = [];
      const saved = last.filter(({ storage }) => storage === "saved");
      const newest = new Map(
        saved
          .toSorted((left, right) => left.revision - right.revision)
          .map((view) => [view.id, view]),
      );
      for (const { id, text } of newest.values()) {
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
