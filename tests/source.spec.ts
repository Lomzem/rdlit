import { expect, type Page } from "@playwright/test";
import {
  box,
  copyOf,
  editor,
  expectSource,
  open,
  registerIn,
  strip,
  test,
  untilStored,
} from "./chip.ts";

const FIELD = "field { sw = rw; hw = r; }";
const NAMES = ["R0", "R1", "R2"];
const REGISTERS = NAMES.map(
  (name, index) => `  reg {\n    ${FIELD} F${index}[0:0] = 0;\n  } ${name} @ 0x${index * 4};\n`,
);
/** The first folder of a file also declares its property, far from the register. */
const TEXT = `addrmap top {\n${REGISTERS.join("")}};\n`;
/** The source draws only a part of this text at a time. */
const LONG = TEXT.replace("  reg {\n    ".concat(FIELD, " F2"), (part) => {
  const lines = Array.from({ length: 300 }, (_, line) => `  // ${line}\n`);
  return lines.join("") + part;
});

async function moveToFolder(page: Page, name: string, folder: string) {
  await registerIn(page, name).focus();
  await page.keyboard.press("m");
  await page.keyboard.type(folder);
  // The folder that the register has already is no destination.
  if ((await page.locator("[data-destination][aria-current=true]").count()) === 0) {
    await page.keyboard.press("Escape");
    return;
  }
  await page.keyboard.press("Enter");
  await expect(strip(page)).toContainText("Move 1");
}

test("a step of undo with several changes gives the open source its text back", async ({
  page,
}) => {
  await open(page, TEXT);
  await page.keyboard.press("Control+e");
  await moveToFolder(page, "R1", "Alpha");
  await expect(editor(page)).toContainText("property doc_group");
  await page.keyboard.press("Control+z");
  await expect(editor(page)).not.toContainText("doc_group");
  await expectSource(page);
  await editor(page).getByText("F0[0:0]").click();
  await page.keyboard.press("End");
  for (let key = 0; key < 5; key += 1) await page.keyboard.press("Backspace");
  await expectSource(page);
  await expect(editor(page)).toContainText("F0[0:");
});

/** Gives the lines of a text two line breaks in turn. */
function withBreaks(text: string, ...breaks: readonly [string, string]) {
  return text.split("\n").reduce((all, line, index) => all + breaks[(index + 1) % 2] + line);
}

const LENGTHS = { short: TEXT, long: LONG };
const FILES = Object.entries(LENGTHS).flatMap(([length, text]) => [
  { name: `${length} LF`, text },
  { name: `${length} CRLF`, text: withBreaks(text, "\r\n", "\r\n") },
  { name: `${length} LF first`, text: withBreaks(text, "\n", "\r\n") },
  { name: `${length} CRLF first`, text: withBreaks(text, "\r\n", "\n") },
]);

test("undo above the drawn part of a file with CRLF leaves the source whole", async ({ page }) => {
  const faults: string[] = [];
  page.on("pageerror", ({ message }) => faults.push(message));
  await open(page, withBreaks(LONG, "\r\n", "\r\n"));
  await page.keyboard.press("Control+e");
  await registerIn(page, "R0").click();
  // One more character, so that after the undo each LF stands where a CR was.
  await box(page, "Register name").fill("R00");
  await page.keyboard.press("Enter");
  await registerIn(page, "R00").waitFor();
  await page.getByRole("button", { name: "Back to registers" }).click();
  await registerIn(page, "R2").click();
  await expect(editor(page).getByText("F2[0:0]")).toBeVisible();
  await registerIn(page, "R2").focus();
  await page.keyboard.press("Control+z");
  await expectSource(page);
  await expect(registerIn(page, "R0")).toBeVisible();
  expect(faults).toEqual([]);
});

/** Numbers that look random, and are the same in each run. */
function randomFrom(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return Math.floor((state / 2_147_483_648) * below);
  };
}

/** The text without the folders, which also shows what stays when one comes. */
function withoutFolders(text: string) {
  return text.replaceAll(/\s*(?:property )?doc_group (?:=[^;]*|\{[^}]*\});\s*/gu, "|");
}

/** The words of the text outside its folders. */
function outsideFolders(text: string) {
  return withoutFolders(text)
    .replaceAll(/[|\s]+/gu, " ")
    .trim();
}

type Check = (before: string, after: string) => void;
type Action = (page: Page, random: (below: number) => number) => Promise<Check>;

const undo: Action = async (page) => {
  await page.keyboard.press("Control+z");
  return () => undefined;
};

const ACTIONS: readonly Action[] = [
  async (page, random) => {
    await moveToFolder(
      page,
      NAMES[random(NAMES.length)] ?? "",
      "Folder_of_a_length".slice(0, 6 + random(12)),
    );
    return (before, after) => {
      expect(outsideFolders(after)).toBe(outsideFolders(before));
      expect(after.match(/doc_group =/gu)?.length).toBeLessThanOrEqual(NAMES.length);
    };
  },
  async (page, random) => {
    const [at, value] = [random(NAMES.length), random(2)];
    await registerIn(page, NAMES[at] ?? "").focus();
    await page.keyboard.press("Enter");
    await box(page, `F${at} name`).waitFor();
    await box(page, `F${at} reset`).fill(String(value));
    await page.keyboard.press("Enter");
    return (before, after) => {
      const field = `F${at}[0:0] = `;
      expect(after).toBe(before.replace(`${field}${1 - value}`, `${field}${value}`));
    };
  },
  async (page, random) => {
    const [at, note] = [random(NAMES.length), ` // ${random(100)}`];
    await registerIn(page, NAMES[at] ?? "").click();
    await editor(page).getByText(`F${at}[0:0]`).click();
    await page.keyboard.press("End");
    await page.keyboard.type(note);
    return (before, after) => {
      const lines = before.split(/(?=\r?\n)/u);
      const line = lines.findIndex((text) => text.includes(`F${at}[0:0]`));
      expect(after).toBe(lines.with(line, `${lines[line]}${note}`).join(""));
    };
  },
  undo,
  /** The change can be outside the part that the source draws for this register. */
  async (page, random) => {
    await registerIn(page, NAMES[random(NAMES.length)] ?? "").click();
    return undo(page, random);
  },
  async (page) => {
    await page.keyboard.press("Control+Shift+z");
    return () => undefined;
  },
];

/** `SEEDS=100 STEPS=50` make a long run. */
const SEEDS = Number(process.env.SEEDS ?? 2);
const STEPS = Number(process.env.STEPS ?? 14);

for (const { name, text } of FILES) {
  for (let seed = 1; seed <= SEEDS; seed += 1) {
    test(`the open source shows the document after each of many steps, ${name} ${seed}`, async ({
      page,
    }) => {
      const random = randomFrom(seed);
      const faults: string[] = [];
      page.on("pageerror", ({ message }) => faults.push(message));
      await open(page, text);
      await page.keyboard.press("Control+e");
      let before = await copyOf(page);
      expect(before).toBe(text);
      for (let step = 0; step < STEPS; step += 1) {
        const check = await ACTIONS[random(ACTIONS.length)]?.(page, random);
        // An edit of the map can still be on its way to the text.
        await untilStored(page);
        await expect(page.getByLabel("Reading")).toHaveCount(0);
        await expectSource(page);
        expect(faults).toEqual([]);
        const after = await copyOf(page);
        check?.(before, after);
        before = after;
      }
    });
  }
}
