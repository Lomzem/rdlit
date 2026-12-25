import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { ESLint } from "eslint";

const eslint = new ESLint({
  cwd: resolve(import.meta.dirname, ".."),
  ruleFilter: ({ ruleId }) => !ruleId.startsWith("shadcn/"),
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
const SYNTAX = "no-restricted-syntax";
const PLACEMENT = "rdlit/feature-placement";
const WORKER = "rdlit/worker-file";

test.each([
  ["a heading", "<h2>Registers</h2>"],
  ["a label", "<label>Reset value <input /></label>"],
  ["a button of four words", "<button>Go to next error</button>"],
  [
    "many short labels",
    "<div><span>Name</span><span>Offset</span><span>Width</span><b>Reset</b><i>Bits</i></div>",
  ],
  ["user content", "<span>{register.name}</span>"],
  ["an accessible name", '<button aria-label="Close the editor">x</button>'],
  ["a file filter", '<FilePicker accept=".rdl,.svd,.json,.xml,.txt" />'],
  ["a path", '<FileTree path="/a/b/c/d/uart.rdl" />'],
  ["an identifier", '<RegisterField value="uart_tx_ctrl_reg_field" />'],
  ["a view box", '<Icon viewBox="0 0 24 24" />'],
  ["a description from data", "<Field description={desc} />"],
  ["no description", "<Field description={null} />"],
  ["a description turned off", "<Field description={false} />"],
  [
    "a shortcut",
    "<button>Open the next file <kbd>Ctrl Shift O</kbd></button><kbd>Ctrl Shift Alt Page Down</kbd>",
  ],
  [
    "a hidden description",
    '<Dialog.Description class="sr-only">Choose the file that you want to open</Dialog.Description>',
  ],
  ["a tooltip with its keys", '<button title="Format file (Ctrl+Shift+F)">x</button>'],
  ["a tooltip with one key", '<button title="Go to next error (F8)">x</button>'],
  ["a tooltip with key symbols", '<button title="Go to next error (⌘⇧F)">x</button>'],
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
  [
    "a sentence with words in brackets",
    '<button title="Go to the next error (press the key)">x</button>',
    TEXT,
  ],
  ["a label with a note in brackets", '<label title="Reset value of field (hex)">x</label>', TEXT],
  ["a sentence in a component prop", '<Empty text="Select a register to edit" />', TEXT],
  ["a sentence for a screen reader", '<img alt="Select a register to edit" />', TEXT],
  ["a sentence in a label", '<nav aria-label="Select a register to edit"></nav>', TEXT],
  ["a sentence beside a shortcut", "<div>Press <kbd>O</kbd> to open a file</div>", TEXT],
  ["a description from a choice", '<Field description={wide ? "Registers" : desc} />', TEXT],
  ["a description part", "<Card.Description>Registers</Card.Description>", TEXT],
  ["a description prop", '<Field description="Registers" />', TEXT],
  ["a subtitle part", "<Panel.Subtitle>Registers</Panel.Subtitle>", SUBTITLE],
  ["a subtitle prop", '<Panel subtitle="Registers" />', SUBTITLE],
  ["a heading below a heading", "<h1>rdlit</h1>\n<h2>Registers</h2>", SUBTITLE],
])("rejects %s", async (_name, markup, rule) => {
  expect(await lint(FEATURE, markup)).toEqual([rule]);
});

test("rejects a sentence in a shared component", async () => {
  const markup = "<div>Select a register to edit</div>";
  expect(await lint("src/lib/empty.svelte", markup)).toEqual([TEXT]);
  expect(await lint("src/lib/ui/empty.svelte", markup)).toEqual([]);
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
  ["page options", "export const ssr = false;\nexport const config = { a: 1 };", []],
  ["prerender entries", 'export const entries = () => [{ name: "uart" }];', []],
  ["a load function", "export const load = () => ({ name });", [THIN]],
  ["a page option from a call", "export const ssr = isServer();", [THIN]],
  ["a helper", "function parse() {}", [THIN]],
])("a route module with %s", async (_name, source, rules) => {
  for (const file of ["src/routes/+page.ts", "src/routes/+layout.ts"]) {
    expect(await lintSource(file, source)).toEqual(rules);
  }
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

test("a component without a script belongs to a feature", async () => {
  expect(await lint("src/helpers/stray.svelte", "<b>x</b>")).toEqual([PLACEMENT]);
  expect(await lint("src/lib/ui/badge.svelte", "<b>x</b>")).toEqual([]);
});

test.each([
  ["throw", "<button onclick={() => { throw error; }}>Save</button>", "rdlit/no-throw"],
  ["try", "<button onclick={() => { try { f(); } catch {} }}>Save</button>", "rdlit/no-try"],
])("rejects %s in a markup handler", async (_name, markup, rule) => {
  expect(await lint(FEATURE, markup)).toEqual([rule]);
});

const TYPESCRIPT = "let { register } = $props();";
const nest = (levels: number, open: string, close: string) =>
  `${open.repeat(levels)}f();${close.repeat(levels)}`;
const onclick = (body: string) => `<button onclick={() => { ${body} }}>Save</button>`;

test.each([
  ["$derived", "let width = $derived(msb - lsb);"],
  ["a check for an effect", "const tracks = $effect.tracking();"],
])("passes %s", async (_name, script) => {
  expect(await lint(FEATURE, "<b {@attach setup}>x</b>", script)).toEqual([]);
  expect(await lintSource("src/features/probe/probe.svelte.ts", script)).toEqual([]);
});

test.each(["$effect", "$effect.pre", "$effect.root"])("rejects %s", async (rune) => {
  const script = `${rune}(() => save(name));`;
  expect(await lint(FEATURE, "", script)).toEqual([SYNTAX]);
  expect(await lintSource("src/features/probe/probe.svelte.ts", script)).toEqual([SYNTAX]);
});

test.each([
  ["a type assertion", "{(register as Register).name}"],
  ["a bundled Worker", onclick('new Worker(new URL("./a.ts", import.meta.url));')],
  ["one ternary", '{dirty ? "Save" : "Close"}'],
  ["three nested statements", onclick(nest(3, "if (a) {", "}"))],
  ["three nested callbacks", onclick(nest(3, "run(() => {", "});"))],
  [
    "three nested blocks in a snippet",
    "{#snippet row()}{#if a}{#each b as c}{#key c}{c}{/key}{/each}{/if}{/snippet}",
  ],
  [
    "a long else-if chain",
    "{#if a}{a}{:else if b}{b}{:else if c}{c}{:else if d}{d}{:else if e}{e}{/if}",
  ],
])("markup passes %s", async (_name, markup) => {
  expect(await lint(FEATURE, markup, TYPESCRIPT)).toEqual([]);
});

test.each([
  ["any", "{(register as any).name}", SYNTAX],
  ["a Worker from a path", onclick('new Worker("/a.js");'), WORKER],
  ["a global Worker", onclick('new globalThis.Worker("/a.js");'), WORKER],
  ["an imported Worker", '{#await import("./a.ts?worker")}{/await}', WORKER],
  ["a nested ternary", '{a ? "Save" : b ? "Close" : "Open"}', "no-nested-ternary"],
  ["four nested statements", onclick(nest(4, "if (a) {", "}")), "max-depth"],
  ["four nested callbacks", onclick(nest(4, "run(() => {", "});")), "max-nested-callbacks"],
  [
    "four nested blocks",
    "{#if a}{#await b then c}{#each c as d}{#key d}{d}{/key}{/each}{/await}{/if}",
    SYNTAX,
  ],
  [
    "four nested blocks of one kind",
    "{#if a}{:else}{#if b}{#if c}{#if d}{d}{/if}{/if}{/if}{/if}",
    SYNTAX,
  ],
])("markup rejects %s", async (_name, markup, rule) => {
  expect(await lint(FEATURE, markup, TYPESCRIPT)).toEqual([rule]);
});
