import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Schema } from "effect";
import { chromium, expect, type Page } from "@playwright/test";
import { answerDialogs, choose, click, load, pickFolder, test } from "./fixture.ts";
import { Git, scratch } from "./git.ts";

const FILE = "repository/regs.rdl";
const Settings = Schema.Record(Schema.String, Schema.Unknown);
const Preferences = Schema.fromJsonString(
  Schema.StructWithRest(Schema.Struct({ profile: Settings }), [Settings]),
);

function createRepository(disk: string, name = "repository") {
  const git = Git.init(join(disk, name));
  git.commit({ "regs.rdl": `text of ${name}` });
  return git;
}

/** What the caller sees of the folder from an earlier visit. */
function look(page: Page) {
  return page.evaluate(async () => {
    const read = await repository.read();
    return {
      permission: await repository.permission(),
      read: "value" in read ? read.value.text : read.reason,
    };
  });
}

/** A handle to the open file comes from the document storage, so the test keeps it in a store. */
async function keepFile(page: Page) {
  await page.evaluate(async (path) => {
    const file = await repositories.fileAt(folder, path);
    const cache = await new Promise<IDBDatabase>((resolve) => {
      const opening = indexedDB.open("test");
      opening.addEventListener("upgradeneeded", () => opening.result.createObjectStore("file"));
      opening.addEventListener("success", () => resolve(opening.result));
    });
    const writing = cache.transaction("file", "readwrite");
    writing.objectStore("file").put(file, "file");
    await new Promise((resolve) => writing.addEventListener("complete", resolve));
    cache.close();
  }, FILE);
}

async function visitAgain(page: Page, url: string) {
  await load(page, url);
  return page.evaluate(async () => {
    const cache = await new Promise<IDBDatabase>((resolve) => {
      const opening = indexedDB.open("test");
      opening.addEventListener("success", () => resolve(opening.result));
    });
    const reading = cache.transaction("file").objectStore("file").get("file");
    const file: unknown = await new Promise((resolve) => {
      reading.addEventListener("success", () => resolve(reading.result));
    });
    if (!(file instanceof FileSystemFileHandle)) throw new Error("The test kept no file");
    const known = await repositories.known(file);
    if (typeof known !== "object") return false;
    globalThis.repository = known;
    return true;
  });
}

test("remembers the folder, and one click gives access again", async ({ baseURL }) => {
  const url = String(baseURL);
  const [disk, profile] = [scratch("access"), scratch("profile")];
  createRepository(disk);
  const options = { channel: "chromium", args: ["--deny-permission-prompts"], baseURL: url };
  let context = await chromium.launchPersistentContext(profile, options);
  const first = await context.newPage();
  await load(first);
  await pickFolder(first, disk);
  expect(await choose(first, disk, FILE)).toBeUndefined();
  await keepFile(first);

  await test.step("a reload needs no click", async () => {
    expect(await visitAgain(first, url)).toBe(true);
    expect(await look(first)).toEqual({ permission: "granted", read: "text of repository" });
  });

  const second = await context.newPage();
  await first.close();
  await test.step("a later visit needs one", async () => {
    // The browser forgets the access some time after the last tab of the site closes.
    await expect
      .poll(async () => {
        await visitAgain(second, url);
        return look(second);
      })
      .toEqual({ permission: "prompt", read: "permission-prompt" });
  });

  await test.step("the user grants it, and the same repository works", async () => {
    // Nothing can answer the question of the browser in a test. The dialog grants the same access.
    await pickFolder(second, disk);
    await click(second);
    expect(await second.evaluate(() => repository.allow())).toEqual({ value: undefined });
    expect(await look(second)).toEqual({ permission: "granted", read: "text of repository" });
  });

  await test.step("the user refuses it", async () => {
    const third = await context.newPage();
    await second.close();
    await expect
      .poll(async () => {
        await visitAgain(third, url);
        return (await look(third)).permission;
      })
      .toBe("prompt");
    await click(third);
    // Chromium takes the first refusal as a dismissal, after which the user can try again.
    const answers = await third.evaluate(async () => [
      await repository.allow(),
      await repository.allow(),
    ]);
    expect(answers).toEqual([{ reason: "permission-prompt" }, { reason: "permission-denied" }]);
  });

  await context.close();
  await test.step("the settings of the browser block it", async () => {
    const path = join(profile, "Default/Preferences");
    const preferences = Schema.decodeUnknownSync(Preferences)(readFileSync(path, "utf8"));
    const blocked = { default_content_setting_values: { file_system_read_guard: 2 } };
    const profileSettings = { ...preferences.profile, ...blocked };
    writeFileSync(path, JSON.stringify({ ...preferences, profile: profileSettings }));
    context = await chromium.launchPersistentContext(profile, options);
    const page = await context.newPage();
    expect(await visitAgain(page, url)).toBe(true);
    expect(await look(page)).toEqual({ permission: "denied", read: "permission-denied" });
    await click(page);
    expect(await page.evaluate(() => repository.allow())).toEqual({ reason: "permission-denied" });
  });
  await context.close();
  for (const directory of [disk, profile]) rmSync(directory, { recursive: true });
});

test("a closed dialog changes nothing", async ({ page, disk }) => {
  createRepository(disk);
  await answerDialogs(page);
  await click(page);
  const given = await page.evaluate(async (path) => {
    const file = await repositories.fileAt(folder, path);
    return [await repositories.choose(file), (await repositories.known(file)) === undefined];
  }, FILE);
  expect(given).toEqual(["cancelled", true]);
});

test("does not remember a folder that it cannot use", async ({ page, disk }) => {
  createRepository(disk);
  mkdirSync(join(disk, "plain"));
  writeFileSync(join(disk, "plain/regs.rdl"), "");
  expect(await choose(page, disk, "plain/regs.rdl")).toBe("no-repository");
  expect(await choose(page, join(disk, "repository"), "plain/regs.rdl")).toBe("file-outside");
  await expect.poll(() => page.workers().length).toBe(0);
  const known = await page.evaluate(
    async (path) =>
      (await repositories.known(await repositories.fileAt(folder, path))) !== undefined,
    FILE,
  );
  expect(known).toBe(false);
});

test("finds the folder of each file again", async ({ page, disk }) => {
  for (const name of ["one", "two"]) {
    createRepository(disk, name);
    expect(await choose(page, join(disk, name), `${name}/regs.rdl`)).toBeUndefined();
  }
  const texts = await page.evaluate(async () => {
    const found = ["one/regs.rdl", "two/regs.rdl"].map(async (path) => {
      const known = await repositories.known(await repositories.fileAt(folder, path));
      return typeof known === "object" ? [known.name, await known.read()] : known;
    });
    return Promise.all(found);
  });
  expect(texts).toMatchObject([
    ["one", { value: { text: "text of one" } }],
    ["two", { value: { text: "text of two" } }],
  ]);
});

test("tells that the folder is gone", async ({ page, disk }) => {
  createRepository(disk);
  expect(await choose(page, join(disk, "repository"), FILE)).toBeUndefined();
  renameSync(join(disk, "repository"), join(disk, "moved"));
  expect(await page.evaluate(() => repository.read())).toEqual({ reason: "folder-missing" });
  renameSync(join(disk, "moved"), join(disk, "repository"));
  expect((await look(page)).read).toBe("text of repository");
});

test("keeps the folders that two tabs choose at the same time", async ({ page, disk, context }) => {
  createRepository(disk);
  expect(await choose(page, join(disk, "repository"), FILE)).toBeUndefined();
  const other = await context.newPage();
  await load(other);
  await pickFolder(other, disk);
  const tabs = [
    { tab: page, name: "one" },
    { tab: other, name: "two" },
  ];
  for (const { tab, name } of tabs) {
    createRepository(disk, name);
    const stop = await answerDialogs(tab, join(disk, name));
    await click(tab);
    await tab.evaluate(async (path) => {
      const channel = new BroadcastChannel("tabs");
      const [started, chosen] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
      const reached = Promise.withResolvers<void>();
      channel.addEventListener("message", () => reached.resolve());
      // Each tab knows the old folders now and stores its own only when the other one does too.
      FileSystemHandle.prototype.isSameEntry = async function (this: FileSystemHandle, entry) {
        channel.postMessage("reached");
        await reached.promise;
        return this.name === entry.name;
      };
      const show = globalThis.showDirectoryPicker;
      globalThis.showDirectoryPicker = async (options) => {
        const picked = await show(options);
        chosen.resolve();
        await started.promise;
        return picked;
      };
      globalThis.start = started.resolve;
      running = [repositories.choose(await repositories.fileAt(folder, path))];
      await chosen.promise;
    }, `${name}/regs.rdl`);
    await stop();
  }
  await Promise.all(
    tabs.map(({ tab }) =>
      tab.evaluate(async () => {
        start();
        await Promise.all(running);
      }),
    ),
  );
  const known = await other.evaluate(async () => {
    const paths = ["repository", "one", "two"].map((name) => `${name}/regs.rdl`);
    const found = paths.map(async (path) =>
      repositories.known(await repositories.fileAt(folder, path)),
    );
    return (await Promise.all(found)).map((repository) => repository !== undefined);
  });
  expect(known).toEqual([true, true, true]);
});

test("tells that the system refuses a file", async ({ page, disk }) => {
  const git = createRepository(disk);
  const id = git.run("rev-parse", "HEAD:regs.rdl");
  const object = join(git.directory, ".git/objects", id.slice(0, 2), id.slice(2));
  expect(await choose(page, disk, FILE)).toBeUndefined();
  for (const [path, mode] of [
    [object, 0o400],
    [join(git.directory, ".git/objects", id.slice(0, 2)), 0o700],
    [join(git.directory, ".git/objects"), 0o700],
    [join(git.directory, ".git"), 0o700],
  ] as const) {
    chmodSync(path, 0);
    expect(await page.evaluate(() => repository.read())).toEqual({ reason: "unreadable" });
    chmodSync(path, mode);
    expect((await look(page)).read).toBe("text of repository");
  }
});
