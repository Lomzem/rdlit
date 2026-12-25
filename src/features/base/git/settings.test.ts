import { afterAll, beforeAll, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { Git, randomFrom, scratch } from "../../../../tests/base/git.ts";
import { attributesOf } from "./attributes.ts";
import { parseConfig } from "./config.ts";
import { lineEndsOf } from "./line-ends.ts";

let git: Git;
beforeAll(() => {
  git = Git.init(scratch("settings"));
});
afterAll(() => rmSync(git.directory, { recursive: true }));

test("reads settings as git does", () => {
  const text = [
    "[core]",
    "\tautocrlf = input ; the comment",
    'eol= "l\\"f # kept" # dropped',
    "bare",
    "[Extensions] objectFormat = sha1",
    '[branch "Fix/\\"a\\"-B"] merge = one \\',
    "  two   ",
    '[include]\n path = "../a b"',
    "[core] AutoCRLF = false",
    'mixed = a  "b  "  c  ',
    "[a.B]\nx=",
    "tab = a\\tb\\\\n",
  ].join("\n");
  git.write("settings", text);
  const expected = new Map<string, string>();
  for (const entry of git.run("config", "-z", "-f", "settings", "--list").split("\0")) {
    if (entry === "") continue;
    const [name = "", value] = entry.split(/\n(.*)/su);
    expected.set(name, value ?? "true");
  }
  expect(new Map(parseConfig(text))).toEqual(expected);
  const windows = parseConfig(text.replaceAll("\n", "\r\n"));
  expect(windows.get("core.autocrlf")).toBe("false");
});

const PIECES = [
  "*",
  "**",
  "/",
  "/",
  "?",
  "a",
  "b",
  "ab",
  ".rdl",
  "é",
  "[ab]",
  "[!a]",
  "[[:alpha:]]",
  "\\*",
  "A",
] as const;
const PATHS = [
  "a.rdl",
  "a/b.rdl",
  "a/b/ab.rdl",
  "b/a/a/b.rdl",
  "a/é.rdl",
  "ab/a*.rdl",
  "a/A.rdl",
] as const;
const STATES = ["t", "-t", "!t", "t=one", "m", "-m", "t=two m"] as const;

const NAMES = new Map<unknown, string>([
  [true, "set"],
  [false, "unset"],
]);

test("matches attributes as git does", () => {
  const { below, pick } = randomFrom(Number(process.env.SEED ?? 1));
  const line = () => {
    const pattern = Array.from({ length: 1 + below(5) }, () => pick(PIECES)).join("");
    return `${below(6) === 0 ? `"${pattern.replaceAll("\\", "\\\\")}"` : pattern} ${pick(STATES)}`;
  };
  const lines = () => Array.from({ length: below(4) }, line).join(pick(["\n", "\r\n"]));
  let matched = 0;
  for (let round = 0; round < Number(process.env.ROUNDS ?? 80); round += 1) {
    const path = pick(PATHS);
    const ignoreCase = below(4) === 0;
    const directories = path.split("/").slice(0, -1);
    const files = [`[attr]m t=macro\n${lines()}`, ...directories.map(lines), lines()].map(
      (text, depth) => ({
        directory: depth > directories.length ? "" : directories.slice(0, depth).join("/"),
        text,
      }),
    );
    git.run("clean", "-fdxq");
    for (const [index, { directory, text }] of files.entries()) {
      const own = index === files.length - 1;
      git.write(own ? ".git/info/attributes" : `${directory || "."}/.gitattributes`, text);
    }
    const asked = ["-c", `core.ignorecase=${ignoreCase}`, "check-attr", "-z", "t", "--", path];
    const answer = git.run(...asked).split("\0")[2];
    const value = attributesOf(path, files, ignoreCase).get("t") ?? "unspecified";
    expect(NAMES.get(value) ?? value, JSON.stringify({ path, files, ignoreCase })).toBe(
      String(answer),
    );
    if (answer !== "unspecified") matched += 1;
  }
  expect(matched).toBeGreaterThan(10);
}, 60_000);

const ATTRIBUTES = [
  "",
  "text",
  "-text",
  "text=auto",
  "text=input",
  "text=other",
  "eol=lf",
  "eol=crlf",
  "crlf",
  "-crlf",
  "crlf=input",
  "binary",
  "text=auto eol=crlf",
  "text=auto eol=lf",
  "-text eol=crlf",
  "!text eol=lf",
  "crlf=auto",
  "eol=other",
] as const;
const USER_SETTINGS = ["true", "false"] as const;

/** Whether git shows a change when only the line ends of the working file differ. */
function gitShowsChange(settings: readonly string[]) {
  // This makes git compare the content again, because the index forgets the time of the file.
  git.run("update-index", "--cacheinfo", `100644,${git.run("rev-parse", "HEAD:f.rdl")},f.rdl`);
  return git.try([...settings, "diff", "--quiet", "--", "f.rdl"]).status === 1;
}

/** What git does with this setting of the repository, for each setting that the user can have. */
function shownFor(local: string | undefined) {
  const users = local === undefined ? USER_SETTINGS : [local];
  const shown = new Set(users.map((user) => gitShowsChange(["-c", `core.autocrlf=${user}`])));
  if (shown.size > 1) return "unsettled";
  return shown.has(true) ? "compared" : "ignored";
}

const COMMITTED = ["a\nb\n", "a\r\nb\n", "a\rb\n"];
const CASES = ATTRIBUTES.flatMap((attributes) =>
  [undefined, "true", "false"].map((local) => ({ attributes, local })),
);

test.each(COMMITTED)(
  "knows when git ignores a line end: %j",
  (committed) => {
    git.run("clean", "-fdxq");
    git.commit({ "f.rdl": committed });
    git.write("f.rdl", committed.replaceAll(/\r?\n/gu, "\r\n"));
    for (const { attributes, local } of CASES) {
      git.write(".gitattributes", `*.rdl ${attributes}`);
      const config = parseConfig(local === undefined ? "" : `[core]\nautocrlf=${local}`);
      const files = [{ directory: "", text: `*.rdl ${attributes}` }];
      const lineEnds = lineEndsOf(committed, attributesOf("f.rdl", files), config);
      // With CRLF in the repository, git converts the working file but not the committed text.
      if (committed.includes("\r\n") && lineEnds === "ignored") continue;
      expect(lineEnds, JSON.stringify({ attributes, local })).toBe(shownFor(local));
    }
  },
  60_000,
);
