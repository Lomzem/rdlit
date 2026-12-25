import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync } from "node:fs";
import { Git, harm, randomFrom, roundsOf, scratch } from "../../../../tests/base/git.ts";
import { attributesOf } from "./attributes.ts";
import { parseConfig, settingsOf } from "./config.ts";
import { conversionsOf, lineEndsOf } from "./line-ends.ts";

// Each test starts git many times, which is slow on a busy machine.
setDefaultTimeout(60_000);

const seed = Number(process.env.SEED ?? 1);

let git: Git;
beforeAll(() => {
  git = Git.init(scratch("settings"));
});
afterAll(() => rmSync(git.directory, { recursive: true }));

/** The settings that git reads from the text, or undefined if it refuses the text. */
function settingsInGit(text: string | Buffer) {
  git.write("settings", text);
  const { status, stdout } = git.try(["config", "-z", "-f", "settings", "--list"]);
  if (status !== 0) return undefined;
  const settings = new Map<string, string>();
  for (const entry of stdout.toString().split("\0")) {
    if (entry === "") continue;
    const [name = "", value] = entry.split(/\n(.*)/su);
    settings.set(name, value ?? "true");
  }
  return settings;
}

const CONFIG = [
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
const CONFIG_PIECES = [
  "[core]",
  '[a "b"]',
  "\n",
  "\n",
  "\r\n",
  "x",
  "x=",
  " ",
  "\t",
  "\r",
  '"',
  "\\",
  "\\n",
  ";",
  "#",
  "[",
  "]",
  "-",
  "1",
  ".",
] as const;

test("reads or refuses settings as git does", () => {
  const random = randomFrom(seed);
  for (const text of [CONFIG, `\uFEFF${CONFIG.replaceAll("\n", "\r\n")}`]) {
    expect(parseConfig(text)).toEqual(settingsInGit(text));
  }
  let refused = 0;
  for (let round = 0; round < roundsOf(100, 1500); round += 1) {
    const pieces = Array.from({ length: 1 + random.below(12) }, () => random.pick(CONFIG_PIECES));
    const bytes =
      round % 2 === 0 ? Buffer.from(pieces.join("")) : harm(Buffer.from(CONFIG), random);
    // Git reads a value up to this byte, and nothing healthy has one.
    if (bytes.includes(0)) continue;
    const text = bytes.toString();
    const given = parseConfig(text);
    expect(given, JSON.stringify(text)).toEqual(settingsInGit(bytes));
    if (given === undefined) refused += 1;
  }
  expect(refused).toBeGreaterThan(20);
}, 30_000);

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
  "[^[:upper:]-]",
  "[z-ab]",
  "[z-a]",
  "[a-b-c]",
  "[]a]",
  "[\\]a]",
  "[A-C]",
  "[[:toString:]]",
  "[[:a]",
  "[",
  "]",
  "\\",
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
const STATES = [
  "t",
  "-t",
  "!t",
  "t=one",
  "m",
  "-m",
  "t=two m",
  "-t=one",
  "t a/b",
  "t builtin_a",
  "t --a",
] as const;

const NAMES = new Map<unknown, string>([
  [true, "set"],
  [false, "unset"],
]);

test("matches attributes as git does", () => {
  const { below, pick } = randomFrom(seed);
  const line = () => {
    const pattern = Array.from({ length: 1 + below(5) }, () => pick(PIECES)).join("");
    return `${below(6) === 0 ? `"${pattern.replaceAll("\\", "\\\\")}"` : pattern} ${pick(STATES)}`;
  };
  const lines = () => Array.from({ length: below(4) }, line).join(pick(["\n", "\r\n"]));
  let matched = 0;
  for (let round = 0; round < roundsOf(100, 1500); round += 1) {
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
  expect(matched).toBeGreaterThan(5);
});

test("leaves out a line that is too long for git", () => {
  git.write(".git/info/attributes", "");
  for (const length of [2047, 2048]) {
    const text = "*.rdl t=".padEnd(length, "x");
    git.write(".gitattributes", text);
    const inGit = git.run("check-attr", "t", "--", "a.rdl").endsWith("unspecified");
    const attributes = attributesOf("a.rdl", [{ directory: "", text }], false);
    expect(attributes.has("t"), String(length)).toBe(!inGit);
    expect(inGit).toBe(length === 2048);
  }
});

test("matches a hostile pattern in the time of a healthy one", () => {
  const path = "a".repeat(2000);
  const text = `${"*a".repeat(400)}b t`;
  const start = performance.now();
  expect(attributesOf(path, [{ directory: "", text }], false).has("t")).toBe(false);
  expect(performance.now() - start).toBeLessThan(5000);
});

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
/** What the browser can see, and all that it can mean for one user or another. */
const LOCAL = [
  { config: "", settings: [["core.autocrlf=true"], ["core.autocrlf=false"]] },
  { config: "[core]\nautocrlf=true", settings: [["core.autocrlf=true"]] },
  { config: "[core]\nautocrlf=false", settings: [["core.autocrlf=false"]] },
  {
    config: "[core]\nautocrlf=false\nattributesFile=hidden",
    settings: ["", "text", "-text", "crlf", "-crlf"].map((attributes) => [
      "core.autocrlf=false",
      `core.attributesFile=hidden ${attributes}`,
    ]),
  },
  {
    config: "[core]\nautocrlf=true\n[include]\npath=hidden",
    settings: [
      ["core.autocrlf=true"],
      ["core.autocrlf=false"],
      ["core.attributesFile=hidden text"],
      ["core.attributesFile=hidden -text"],
    ],
  },
] as const;

const FILES = ATTRIBUTES.map((_, index) => `${index}.rdl`);
const COMMITTED = ["a\nb\n", "a\r\nb\n", "a\rb\n"];

/** The files that git shows as changed when only the line ends of the working files differ. */
function changedInGit(blob: string, settings: readonly string[]) {
  // This makes git compare the content again, because the index forgets the time of the file.
  const index = FILES.map((name) => `100644 ${blob}\t${name}\n`).join("");
  git.bytes(["update-index", "--index-info"], index);
  const options = settings.flatMap((setting) => ["-c", setting]);
  return new Set(git.run(...options, "diff", "--name-only").split("\n"));
}

test.each(COMMITTED)("knows when git ignores a line end: %j", (committed) => {
  git.run("clean", "-fdxq");
  for (const attributes of ["", "text", "-text", "crlf", "-crlf"]) {
    git.write(`hidden ${attributes}`, `*.rdl ${attributes}`);
  }
  git.commit(Object.fromEntries(FILES.map((name) => [name, committed])));
  const blob = git.run("rev-parse", "HEAD:0.rdl");
  for (const name of FILES) git.write(name, committed.replaceAll(/\r?\n/gu, "\r\n"));
  const text = ATTRIBUTES.map((attributes, index) => `${index}.rdl ${attributes}`).join("\n");
  git.write(".gitattributes", text);
  for (const { config, settings } of LOCAL) {
    const known = settingsOf(parseConfig(config) ?? new Map());
    expect(known).toBeObject();
    if (typeof known === "string") continue;
    const changed = settings.map((options) => changedInGit(blob, options));
    for (const name of FILES) {
      const shown = new Set(changed.map((names) => names.has(name)));
      const same = shown.has(true) ? "compared" : "ignored";
      const expected = shown.size > 1 ? "unsettled" : same;
      const attributes = attributesOf(name, [{ directory: "", text }], false);
      const given = lineEndsOf(committed, attributes, known);
      // Another file can still say more than these examples do.
      const careful = known.elsewhere && given === "unsettled";
      if (!careful) expect(given, `${name}, ${config}\n${text}`).toBe(expected);
    }
  }
});

const CONVERTED = "a $Id$ a\n";

test.each([
  ["working-tree-encoding=UTF-16LE", CONVERTED, "encoding"],
  ["working-tree-encoding=utf-8", CONVERTED, ""],
  ["working-tree-encoding=UTF8", CONVERTED, ""],
  ["working-tree-encoding=", CONVERTED, ""],
  ["-working-tree-encoding", CONVERTED, ""],
  ["ident", CONVERTED, "ident"],
  ["ident", "$Id: old $\n", "ident"],
  ["ident", "$Id\n$ $Idx$ $Id: a\n$\n", ""],
  ["ident=x", CONVERTED, ""],
  ["-ident", CONVERTED, ""],
  ["filter=other", CONVERTED, "filter"],
  ["filter=lfs", CONVERTED, ""],
  ["filter", CONVERTED, ""],
  ["-filter", CONVERTED, ""],
  ["ident filter=other working-tree-encoding=UTF-16LE", CONVERTED, "encoding,ident,filter"],
])("knows what git changes in the working file with %s in %j", (setting, text, wanted) => {
  git.run("config", "filter.other.smudge", "tr a b");
  git.write(".gitattributes", `converted ${setting}\n`);
  const id = git.bytes(["hash-object", "-w", "--stdin", "--no-filters"], text).toString().trim();
  const working = git.bytes(["cat-file", "--filters", "--path=converted", id]);
  expect(working.equals(Buffer.from(text))).toBe(wanted === "");
  const files = [{ directory: "", text: `converted ${setting}` }];
  expect(conversionsOf(text, attributesOf("converted", files, false)).join()).toBe(wanted);
});
