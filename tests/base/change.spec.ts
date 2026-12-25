import { spawn } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { expect, type Page, type Worker as PageWorker } from "@playwright/test";
import { choose, test } from "./fixture.ts";
import { Git } from "./git.ts";

const FILE = "regs.rdl";

async function readAnd(page: Page, version: { ref: string } | { commit: string }) {
  return page.evaluate(async (wanted) => {
    const read = await repository.read(wanted);
    if ("reason" in read) throw new Error(read.reason);
    globalThis.last = read.value;
    return read.value.text;
  }, version);
}

/** Asks as the caller does when the window gets the focus. */
function isCurrent(page: Page) {
  return page.evaluate(() => repository.isCurrent(last));
}

test("notices a commit, a checkout, a moved tag, and a deleted branch", async ({ page, disk }) => {
  const git = Git.init(join(disk, "repository"));
  const first = git.commit({ [FILE]: "one" });
  git.run("branch", "other");
  git.run("tag", "-a", "-m", "tag", "v1");
  git.commit({ [FILE]: "two" });
  expect(await choose(page, disk, `repository/${FILE}`)).toBeUndefined();
  const HEAD = { ref: "HEAD" };

  expect(await readAnd(page, HEAD)).toBe("two");
  git.write("untracked", "");
  expect(await isCurrent(page)).toEqual({ value: true });
  git.commit({ [FILE]: "three" });
  expect(await isCurrent(page)).toEqual({ value: false });
  expect(await readAnd(page, HEAD)).toBe("three");
  git.run("pack-refs", "--all");
  expect(await isCurrent(page)).toEqual({ value: true });
  git.run("checkout", "-q", "other");
  expect(await isCurrent(page)).toEqual({ value: false });
  expect(await readAnd(page, HEAD)).toBe("one");

  expect(await readAnd(page, { ref: "refs/tags/v1" })).toBe("one");
  expect(await isCurrent(page)).toEqual({ value: true });
  git.run("tag", "-f", "-a", "-m", "again", "v1", "main");
  expect(await isCurrent(page)).toEqual({ value: false });

  expect(await readAnd(page, { ref: "refs/heads/main" })).toBe("three");
  git.run("branch", "-q", "-D", "main");
  expect(await isCurrent(page)).toEqual({ value: false });
  expect(await page.evaluate(() => repository.read({ ref: "refs/heads/main" }))).toEqual({
    reason: "unknown-version",
  });

  expect(await readAnd(page, { commit: first })).toBe("one");
  git.commit({ [FILE]: "four" });
  expect(await isCurrent(page)).toEqual({ value: true });
});

test("reads a version of that moment while git commits and repacks", async ({ page, disk }) => {
  test.setTimeout(60_000);
  const git = Git.init(join(disk, "repository"));
  git.commit({ [FILE]: "text 0" });
  expect(await choose(page, disk, `repository/${FILE}`)).toBeUndefined();

  const script = `for i in $(seq 1 60); do
    printf 'text %s' $i > ${FILE} && git commit -qam "$i" && echo "$i $(date +%s%3N)"
    case $((i % 3)) in 0) git repack -adq && git prune-packed ;; 1) git pack-refs --all --prune ;; esac
  done`;
  const user = ["user.name=Test", "user.email=test@example.com", "gc.auto=0"];
  const settings = Object.fromEntries(
    user.flatMap((setting, index) => {
      const [key = "", value = ""] = setting.split("=");
      return [
        [`GIT_CONFIG_KEY_${index}`, key],
        [`GIT_CONFIG_VALUE_${index}`, value],
      ];
    }),
  );
  const env = { ...process.env, ...settings, GIT_CONFIG_COUNT: String(user.length) };
  const busy = spawn("bash", ["-c", script], { cwd: git.directory, env });
  let output = "";
  busy.stdout.on("data", (chunk) => (output += String(chunk)));
  const ended = once(busy, "exit");

  const reads: { from: number; to: number; given: string }[] = [];
  while (busy.exitCode === null) {
    reads.push(
      ...(await page.evaluate(async () => {
        const both = [1, 2].map(async () => {
          const from = Date.now();
          const [result, history] = await Promise.all([repository.read(), repository.history()]);
          const failed = "reason" in history ? history.reason : undefined;
          const given = "value" in result ? result.value.text : result.reason;
          return { from, to: Date.now(), given: failed ?? given };
        });
        return Promise.all(both);
      })),
    );
  }
  await ended;
  const committed = output
    .trim()
    .split("\n")
    .map((line) => line.split(" ").map(Number));
  const at = (time: number) => committed.findLast(([, when = 0]) => when <= time)?.[0] ?? 0;
  const texts = reads.filter(({ given }) => given !== "changed");
  for (const { from, to, given } of texts) {
    const revision = Number(/^text (\d+)$/u.exec(given)?.[1] ?? Number.NaN);
    expect(revision, given).toBeGreaterThanOrEqual(at(from));
    // The branch moves a moment before git ends and the script tells the time.
    expect(revision, given).toBeLessThanOrEqual(at(to) + 1);
  }
  expect(committed).toHaveLength(60);
  expect(texts.length).toBeGreaterThan(reads.length * 0.9);
});

const FAILURES: Readonly<Record<string, (page: Page, worker: PageWorker) => Promise<void>>> = {
  "the Worker crashed": (_, worker) =>
    worker.evaluate(() => {
      setTimeout(() => {
        throw new Error("crash");
      });
    }),
  "a question did not arrive": (_, worker) =>
    worker.evaluate(() => {
      setTimeout(() => self.dispatchEvent(new MessageEvent("messageerror")));
    }),
  "an answer did not arrive": (page) =>
    page.evaluate(() => {
      started.dispatchEvent(new MessageEvent("messageerror"));
    }),
};

for (const [failure, fail] of Object.entries(FAILURES)) {
  test(`answers again after ${failure}`, async ({ page, disk }) => {
    Git.init(join(disk, "repository")).commit({ [FILE]: "text" });
    await page.evaluate(() => {
      globalThis.Worker = class extends Worker {
        constructor(...options: ConstructorParameters<typeof Worker>) {
          super(...options);
          globalThis.started = this;
        }
      };
    });
    expect(await choose(page, disk, `repository/${FILE}`)).toBeUndefined();
    const [worker] = page.workers();
    if (!worker) throw new Error("There is no Worker");
    await worker.evaluate(() => {
      crypto.subtle.digest = () => new Promise(() => {});
    });
    await page.evaluate(() => {
      running = [repository.read(), repository.history()];
    });
    await fail(page, worker);
    expect(await page.evaluate(() => Promise.all(running))).toEqual([
      { reason: "failed" },
      { reason: "failed" },
    ]);
    const again = await page.evaluate(() => repository.read());
    expect(again).toMatchObject({ value: { text: "text" } });
  });
}

test("stops the work of a request that nobody waits for", async ({ page, disk }) => {
  const git = Git.init(join(disk, "repository"));
  git.commit({ [FILE]: "text" });
  for (let index = 0; index < 25; index += 1) git.commit({ other: String(index) });
  expect(await choose(page, disk, `repository/${FILE}`)).toBeUndefined();
  const [worker] = page.workers();
  if (!worker) throw new Error("There is no Worker");
  await worker.evaluate(() => {
    globalThis.checks = 0;
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    // The first object stays on its way until the Worker knows that nobody waits.
    const cancelled = new Promise((resolve) => {
      self.addEventListener("message", ({ data }: MessageEvent<{ request: { kind: string } }>) => {
        if (data.request.kind === "cancel") setTimeout(resolve);
      });
    });
    crypto.subtle.digest = async (...options) => {
      checks += 1;
      await cancelled;
      return digest(...options);
    };
  });
  await page.evaluate(() => {
    globalThis.giveUp = repository.startHistory();
  });
  await expect.poll(() => worker.evaluate(() => checks)).toBe(1);
  await page.evaluate(() => giveUp());
  await page.waitForTimeout(300);
  expect(await worker.evaluate(() => checks)).toBe(1);
  const ids = await page.evaluate(async () => {
    const history = await repository.history();
    return "value" in history ? history.value.map(({ id }) => id) : history.reason;
  });
  expect(ids).toEqual([git.run("log", "--format=%H", "--", FILE)]);
});
