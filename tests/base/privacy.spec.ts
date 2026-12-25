import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { choose, test } from "./fixture.ts";
import { Git } from "./git.ts";

const FILE = "regs.rdl";

declare global {
  /** The folder that the feature got from the dialog. */
  var granted: FileSystemDirectoryHandle;
}

/** Every file of the directory, with its time and its content. */
function stateOf(directory: string) {
  return readdirSync(directory, { recursive: true, encoding: "utf8" })
    .toSorted()
    .map((name) => {
      const path = join(directory, name);
      const { mtimeMs, mode } = statSync(path);
      return [name, mtimeMs, mode, statSync(path).isFile() && readFileSync(path, "hex")];
    });
}

test("the Worker cannot send anything", async ({ page, disk, baseURL }) => {
  Git.init(join(disk, "repository")).commit({ [FILE]: "text" });
  expect(await choose(page, disk, `repository/${FILE}`)).toBeUndefined();
  const [worker] = page.workers();
  if (!worker) throw new Error("There is no Worker");
  expect(new URL(worker.url()).pathname).toMatch(/^\/_app\/immutable\/workers\//u);

  const answered: string[] = [];
  page.context().on("response", (response) => answered.push(response.url()));
  const sent = await worker.evaluate(async (origin) => {
    const secret = `${origin}/favicon.svg?secret`;
    const opened = [
      new WebSocket(`${origin.replace("http", "ws")}/?secret`),
      new EventSource(secret),
      new Worker(secret),
    ].map(
      (target) =>
        new Promise((resolve, reject) => {
          target.addEventListener("open", resolve);
          target.addEventListener("message", resolve);
          target.addEventListener("error", reject);
        }),
    );
    const attempts = [
      fetch(secret),
      fetch("https://example.com/?secret", { mode: "no-cors" }),
      import(secret),
      ...opened,
    ];
    return (await Promise.allSettled(attempts)).map(({ status }) => status);
  }, String(baseURL));
  expect(sent).toEqual(Array.from({ length: 6 }, () => "rejected"));
  // The same request works on the page, so only the policy of the Worker stops it.
  await page.evaluate(() => fetch("/favicon.svg?page"));
  expect(answered).toEqual([`${String(baseURL)}/favicon.svg?page`]);
});

test("changes nothing in the repository", async ({ page, disk }) => {
  const git = Git.init(join(disk, "repository"));
  for (const text of ["one", "two", "three"]) git.commit({ [FILE]: text });
  git.run("gc", "-q");
  git.commit({ [FILE]: "four" });
  const before = stateOf(disk);
  await page.evaluate(() => {
    const show = showDirectoryPicker;
    globalThis.showDirectoryPicker = async (options) => (globalThis.granted = await show(options));
  });
  expect(await choose(page, disk, `repository/${FILE}`)).toBeUndefined();
  const permissions = await page.evaluate(async () => [
    await granted.queryPermission?.({ mode: "read" }),
    await granted.queryPermission?.({ mode: "readwrite" }),
  ]);
  expect(permissions).toEqual(["granted", "prompt"]);
  const given = await page.evaluate(async () => [
    await repository.read(),
    await repository.history(),
    await repository.versions(),
    await repository.read({ commit: "0000" }),
  ]);
  expect(given.map((one) => "value" in one)).toEqual([true, true, true, false]);
  expect(stateOf(disk)).toEqual(before);
});
