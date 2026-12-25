import { join } from "node:path";
import { expect } from "@playwright/test";
import { choose, load, test } from "./fixture.ts";
import { Git } from "./git.ts";

const LF = "a\nb\n";
const CRLF = "a\r\nb\r\n";

test("gives the exact text of a picked file and of a paste", async ({ page }) => {
  await load(page);
  const given = await page.evaluate(
    async ({ text }) => {
      const { base, outcome } = repositories;
      const file = (...parts: BlobPart[]) => outcome(base.fromFile(new File(parts, "old.rdl")));
      const pointer = "version https://git-lfs.github.com/spec/v1\noid sha256:0\nsize 1\n";
      return {
        file: await file(text),
        marked: await file("\uFEFF", text),
        binary: await file(new Uint8Array([0xff, 0xfe, 0x61])),
        pointer: await file(pointer),
        paste: await outcome(base.fromPaste(text)),
        pastedPointer: await outcome(base.fromPaste(pointer)),
      };
    },
    { text: CRLF },
  );
  const exact = { text: CRLF, bom: false, lineEnds: "unsettled" };
  expect(given).toEqual({
    file: { value: exact },
    marked: { value: { ...exact, bom: true } },
    binary: { reason: "not-utf8" },
    pointer: { reason: "lfs-pointer" },
    paste: { value: exact },
    pastedPointer: { reason: "lfs-pointer" },
  });
});

declare global {
  /** One repository for each path, to see that it finds new settings. */
  var kept: Record<string, Awaited<ReturnType<typeof repositories.known>>>;
}

test("tells how git compares the working file with the text", async ({ page, disk }) => {
  const git = Git.init(join(disk, "repository"));
  git.commit({
    ".gitattributes": "*.rdl text\n",
    "a.rdl": LF,
    "b/b.rdl": LF,
    "b/.gitattributes": "*.rdl -text\n",
    "c/c.rdl": LF,
    "d.txt": LF,
    "e.txt": CRLF,
    "f.txt": `\uFEFF${LF}`,
    "g.rdl": "$Id$",
  });
  git.write(".git/info/attributes", "c/*.rdl eol=other -text\ng.rdl ident filter=other\n");
  expect(await choose(page, disk, "repository/a.rdl")).toBeUndefined();
  await page.evaluate(() => {
    globalThis.kept = {};
  });
  const look = () =>
    page.evaluate(async () => {
      const paths = ["a.rdl", "b/b.rdl", "c/c.rdl", "d.txt", "e.txt", "f.txt", "g.rdl"];
      const all = await Promise.all(
        paths.map(async (path) => {
          const known = (kept[path] ??= await repositories.known(
            await repositories.fileAt(folder, `repository/${path}`),
          ));
          const read = typeof known === "object" ? await known.read() : undefined;
          if (!read || "reason" in read) return read;
          const { text, lineEnds, bom, conversions, replaced } = read.value;
          return [text, lineEnds, bom, ...conversions, ...(replaced ? ["replaced"] : [])];
        }),
      );
      return Object.fromEntries(paths.map((path, index) => [path, all[index]]));
    });
  const settled = {
    "a.rdl": [LF, "ignored", false],
    "b/b.rdl": [LF, "compared", false],
    "c/c.rdl": [LF, "compared", false],
    "e.txt": [CRLF, "compared", false],
    "g.rdl": ["$Id$", "ignored", false, "ident", "filter"],
  };
  expect(await look()).toEqual({
    ...settled,
    "d.txt": [LF, "unsettled", false],
    "f.txt": [LF, "unsettled", true],
  });
  git.run("config", "core.autocrlf", "true");
  expect(await look()).toEqual({
    ...settled,
    "d.txt": [LF, "ignored", false],
    "f.txt": [LF, "ignored", true],
  });
  git.run("config", "extensions.worktreeConfig", "true");
  git.run("config", "--worktree", "core.autocrlf", "false");
  expect(await look()).toMatchObject({ "d.txt": [LF, "compared", false] });
  git.run("replace", "HEAD:d.txt", "HEAD:g.rdl");
  expect(await look()).toMatchObject({ "d.txt": ["$Id$", "compared", false, "replaced"] });
});
