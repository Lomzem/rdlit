import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { ESLint } from "eslint";

const eslint = new ESLint({
  cwd: resolve(import.meta.dirname, ".."),
  ruleFilter: ({ ruleId }) => ruleId.startsWith("rdlit/"),
});

async function lintSource(file: string, source: string) {
  const [result] = await eslint.lintText(source, { filePath: file });
  return result?.messages.map(({ ruleId }) => ruleId);
}

function lint(file: string, markup: string, script = "") {
  const source = script ? `<script lang="ts">\n${script}\n</script>\n${markup}` : markup;
  return lintSource(file, source);
}

const FEATURE = "src/features/probe/probe.svelte";
const PAGE = "src/routes/+page.svelte";
const TEXT = "rdlit/no-explanatory-text";
const SUBTITLE = "rdlit/no-subtitle";
const THIN = "rdlit/thin-route";
const BOUNDARY = "rdlit/feature-boundary";

test.each([
  ["a heading", "<h2>Registers</h2>"],
  ["a label", "<label>Reset value <input /></label>"],
  ["a button of four words", "<button>Go to next error</button>"],
  [
    "many short labels",
    "<div><span>Name</span><span>Offset</span><span>Width</span><b>Reset</b><i>Bits</i></div>",
  ],
  ["user content", "<span>{register.name}</span>"],
  ["an accessible name", '<button aria-label="Close the editor for this file">x</button>'],
  [
    "a hidden description",
    '<Dialog.Description class="sr-only">Choose the file that you want to open</Dialog.Description>',
  ],
  ["a component class", '<Button class="mt-1 mr-2 mb-3 ml-4 w-full">Save</Button>'],
  ["headings of separate sections", "<h1>rdlit</h1><section><h2>Registers</h2></section>"],
])("passes %s", async (_name, markup) => {
  expect(await lint(FEATURE, markup)).toEqual([]);
});

test.each([
  ["a paragraph", "<p>Empty</p>", TEXT],
  ["a sentence", "<div>Select a register to edit</div>", TEXT],
  ["a sentence with inline markup", "<div>Select a <b>register</b> to edit</div>", TEXT],
  ["a sentence in a block", "{#if empty}Select a register to edit{:else}{name}{/if}", TEXT],
  ["a sentence in an expression", '<div>{empty ? "Select a register to edit" : name}</div>', TEXT],
  ["a sentence in a tooltip", '<button title="Select a register to edit">Edit</button>', TEXT],
  ["a sentence in a component prop", '<Empty text="Select a register to edit" />', TEXT],
  ["a description part", "<Card.Description>Registers</Card.Description>", TEXT],
  ["a description prop", '<Field description="Registers" />', TEXT],
  ["a subtitle part", "<Panel.Subtitle>Registers</Panel.Subtitle>", SUBTITLE],
  ["a subtitle prop", '<Panel subtitle="Registers" />', SUBTITLE],
  ["a heading below a heading", "<h1>rdlit</h1>\n<h2>Registers</h2>", SUBTITLE],
])("rejects %s", async (_name, markup, rule) => {
  expect(await lint(FEATURE, markup)).toEqual([rule]);
});

test("rejects a description part under another name", async () => {
  const script = 'import { Description as Note } from "#lib/ui/card/index.ts";';
  expect(await lint(FEATURE, "<Note>Registers</Note>", script)).toEqual([TEXT]);
});

test("a route may only render features", async () => {
  const imports = 'import { Workspace } from "#features/workspace";';
  const props = "let { data } = $props();";
  const head = "<svelte:head><title>rdlit</title></svelte:head>";

  expect(await lint(PAGE, `${head}<Workspace {data} />`, `${imports}\n${props}`)).toEqual([]);
  expect(await lint(PAGE, "<div><Workspace /></div>", imports)).toEqual([THIN]);
  expect(await lint(PAGE, "<Workspace {open} />", `${imports}\nlet open = $state(true);`)).toEqual([
    THIN,
  ]);
});

test.each([
  ["an entry", "", '{#await import("#features/a") then a}{a}{/await}'],
  ["its own Worker", 'new Worker(new URL("./uart.worker.ts", import.meta.url));', ""],
])("a component may load %s", async (_name, script, markup) => {
  expect(await lint(FEATURE, markup, script)).toEqual([]);
});

test.each([
  ["an import", 'import { a } from "../a/internal.ts";', ""],
  ["a type import", 'type A = import("../a/internal.ts").A;', ""],
  ["import() in markup", "", '{#await import("../a/internal.ts") then a}{a}{/await}'],
  ["new URL in markup", "", '<img src={new URL("../a/a.svg", import.meta.url).href} />'],
])("a component may not reach into a feature with %s", async (_name, script, markup) => {
  expect(await lint(FEATURE, markup, script)).toEqual([BOUNDARY]);
});
