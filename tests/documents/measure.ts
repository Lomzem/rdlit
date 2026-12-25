import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium, firefox, type BrowserContext, type CDPSession } from "@playwright/test";
import { Schema } from "effect";
import type { DocumentId } from "#features/documents";

declare function opened(): Promise<void>;

const EDITS = 10_000;
// Collecting a trace slows the page down, so the two passes are separate.
const TRACED_EDITS = 2_500;
const SOURCE_BYTES = 5 * 1024 * 1024;
const EDITS_PER_PLACE = 20;
const MILLISECONDS_BETWEEN_EDITS = 3;
const REOPENINGS = 10;
const FRAME = 16;
const PORT = 4274 + Math.floor(Math.random() * 500);
const url = `http://127.0.0.1:${PORT}`;

const TraceEvent = Schema.Struct({
  name: Schema.Literals(["RunTask", "thread_name"]),
  pid: Schema.Number,
  tid: Schema.Number,
  dur: Schema.optional(Schema.Number),
  args: Schema.Struct({ name: Schema.optional(Schema.String) }),
});

function percentiles(samples: readonly number[]) {
  const sorted = samples.toSorted((left, right) => left - right);
  const at = (share: number) => (sorted[Math.ceil(share * sorted.length) - 1] ?? NaN).toFixed(1);
  return `p50 ${at(0.5)}  p95 ${at(0.95)}  p99 ${at(0.99)}  max ${at(1)}  (n=${sorted.length})`;
}

async function traceTasks(client: CDPSession) {
  const events: (typeof TraceEvent.Type)[] = [];
  client.on("Tracing.dataCollected", ({ value }: { value: readonly unknown[] }) => {
    events.push(...value.filter(Schema.is(TraceEvent)));
  });
  await client.send("Tracing.start", {
    categories: "disabled-by-default-devtools.timeline,__metadata",
    transferMode: "ReportEvents",
  });
  return async () => {
    const complete = new Promise((resolve) => client.once("Tracing.tracingComplete", resolve));
    await client.send("Tracing.end");
    await complete;
    const main = new Set(
      events
        .filter(({ name, args }) => name === "thread_name" && args.name === "CrRendererMain")
        .map(({ pid, tid }) => `${pid}:${tid}`),
    );
    return events
      .filter(({ name, pid, tid }) => name === "RunTask" && main.has(`${pid}:${tid}`))
      .map(({ dur = 0 }) => dur / 1000);
  };
}

interface Typing {
  readonly edits: number;
  readonly bytes: number;
  readonly perPlace: number;
  readonly pause: number;
}

async function typeEdits(options: Typing) {
  const line = "    field { sw = rw; hw = r; } enable[7:4] = 4'h0;\n";
  const source = line.repeat(Math.ceil(options.bytes / line.length)).slice(0, options.bytes);
  const document = await rdlit.open(new File([source], "large.rdl"));
  await opened();
  const typed: number[] = [];
  const waits: number[] = [];
  const calls: number[] = [];
  document.subscribe(({ view }) => {
    const now = performance.now();
    const done = view.storedRevision - waits.length;
    waits.push(...typed.splice(0, done).map((start) => now - start));
  });
  let at = 0;
  for (let edit = 0; edit < options.edits; edit += 1) {
    if (edit % options.perPlace === 0) at = Math.floor(Math.random() * options.bytes);
    const start = performance.now();
    typed.push(start);
    document.insert(at, "x");
    calls.push(performance.now() - start);
    at += 1;
    await new Promise((resolve) => setTimeout(resolve, options.pause));
  }
  await rdlit.until(document, ({ storage }) => storage.state === "saved");
  const { id } = document.view();
  const { length } = document.text();
  await document.close();
  return { id, waits, calls, length };
}

async function reopen(context: BrowserContext, id: DocumentId) {
  const page = await context.newPage();
  await page.goto(url);
  await page.waitForFunction(() => "rdlit" in globalThis);
  const took = await page.evaluate(async (known) => {
    const start = performance.now();
    const document = await rdlit.open(known);
    const { length } = document.text();
    const open = performance.now() - start;
    await document.close();
    return { open, length };
  }, id);
  await page.close();
  return took;
}

type Kind = "chromium" | "firefox";

async function launch(kind: Kind) {
  const profile = await mkdtemp(join(import.meta.dirname, "../../test-results/measure-"));
  const context = await { chromium, firefox }[kind].launchPersistentContext(profile, {
    ...(kind === "chromium" && { channel: "chromium" }),
  });
  const page = await context.newPage();
  await page.goto(url);
  await page.waitForFunction(() => "rdlit" in globalThis);
  const close = async () => {
    await context.close();
    await rm(profile, { recursive: true });
  };
  return { context, page, close };
}

const typing = {
  bytes: SOURCE_BYTES,
  perPlace: EDITS_PER_PLACE,
  pause: MILLISECONDS_BETWEEN_EDITS,
};

async function measureLatency(kind: Kind) {
  const { context, page, close } = await launch(kind);
  await page.exposeFunction("opened", () => undefined);
  const typed = await page.evaluate(typeEdits, { ...typing, edits: EDITS });
  const used = await page.evaluate(async () => (await navigator.storage.estimate()).usage ?? 0);
  await page.close();
  const openings: number[] = [];
  for (let run = 0; run < REOPENINGS; run += 1) {
    const { open, length } = await reopen(context, typed.id);
    if (length !== typed.length) throw new Error(`Reopened ${length} of ${typed.length} units`);
    openings.push(open);
  }
  await close();
  console.log(`${kind}: ${EDITS} edits on ${SOURCE_BYTES} bytes, times in ms
  edit() call   ${percentiles(typed.calls)}
  input to ack  ${percentiles(typed.waits)}
  reopen        ${percentiles(openings)}
  storage used  ${(used / 1024 / 1024).toFixed(1)} MiB`);
}

async function measureTasks() {
  const { context, page, close } = await launch("chromium");
  const client = await context.newCDPSession(page);
  let stop: Awaited<ReturnType<typeof traceTasks>> | undefined;
  await page.exposeFunction("opened", async () => {
    stop = await traceTasks(client);
  });
  await page.evaluate(typeEdits, { ...typing, edits: TRACED_EDITS });
  const tasks = (await stop?.()) ?? [];
  await close();
  const long = tasks.filter((task) => task > FRAME);
  console.log(`chromium: main thread tasks while typing ${TRACED_EDITS} edits, times in ms
  tasks         ${percentiles(tasks)}
  over ${FRAME} ms    ${long.length}`);
}

const server = Bun.spawn(["bun", join(import.meta.dirname, "serve.ts"), String(PORT)]);
await Bun.sleep(1000);
const [what] = process.argv.slice(2);
if (what === "tasks") await measureTasks();
else await measureLatency(what === "firefox" ? "firefox" : "chromium");
server.kill();
