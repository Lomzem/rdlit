import { afterAll, beforeAll, expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { startCompiler, type Compiler, type Sheet } from "#features/compile";
import { Cursor } from "#features/selection";
import { documentOf } from "../support/document.ts";
import { HeldWorker } from "../support/held-worker.ts";
import { nodeNamed, nodesOf } from "../support/sheet.ts";
import { tracesOf } from "./traces.ts";

const Registers = Schema.Array(Schema.Int);
const Step = Schema.Struct({
  step: Schema.Tuple([Schema.String, Schema.Int]),
  rev: Schema.Int,
  worker: Schema.Struct({ at: Schema.Literals(["none", "idle", "busy", "stuck", "dead"]) }),
  work: Schema.Boolean,
  patience: Schema.Int,
  map: Schema.Struct({ regs: Registers, blank: Schema.Boolean }),
  issues: Schema.Struct({ rev: Schema.Int, any: Schema.Boolean }),
  progress: Schema.Literals(["reading", "ready", "stopped"]),
  sel: Schema.Int,
});
type Step = typeof Step.Type;
const decodeTraces = Schema.decodeUnknownSync(Schema.Array(Schema.Array(Step)));

const FAULT = "  bogus = 1;\n";
const END = "};\n";
/** The library takes no map without a register. */
const ALWAYS = "  reg { field { sw = rw; } value[7:0]; } always;\n";
/** For these short texts, the limit is between them, times the factor of the model. */
const [BELOW_LIMIT, ABOVE_LIMIT] = [9, 11];

function registerText(register: number) {
  return `  reg { field { sw = rw; } value[7:0]; } r${register};\n`;
}

function textOf(registers: readonly number[], fault: string) {
  return `addrmap top {\n${registers.map(registerText).join("")}${ALWAYS}${fault}${END}`;
}

function registersOf(sheet: Sheet | undefined) {
  if (!sheet) return [];
  return nodesOf(sheet)
    .map((node) => sheet.name(node))
    .filter((name) => name !== "always")
    .map((name) => Number(name.slice(1)))
    .toSorted((one, two) => one - two);
}

/** The real loop, document and selection. Only the Worker and the clock are held. */
const startReplay = Effect.gen(function* () {
  const document = yield* documentOf(textOf([1, 2], ""));
  const cursor = new Cursor(document, () => compiler);
  const compiler: Compiler = yield* startCompiler(document, () => undefined);

  function replace(old: string, next: string) {
    const from = document.text().indexOf(old);
    document.edit([{ from, to: from + old.length, insert: next }]);
  }

  /** New registers come first or after the last one, so they move the others or do not. */
  function insert(register: number) {
    const next = register % 2 === 0 ? ALWAYS : "  reg {";
    const from = document.text().indexOf(next);
    document.edit([{ from, to: from, insert: registerText(register) }]);
  }

  const perform = Effect.fnUntraced(function* ({ step: [name, register] }: Step, before: Step) {
    const factor = before.patience;
    const worker = HeldWorker.current;
    if (name === "Insert") insert(register);
    else if (name === "Remove") replace(registerText(register), "");
    else if (name === "Break") replace(END, FAULT + END);
    else if (name === "Repair") replace(FAULT, "");
    else if (name === "Clear") replace(document.text(), "");
    else if (name === "Fill") replace("", textOf([register], ""));
    else if (name === "FillBroken") replace("", textOf([register], FAULT));
    else if (name === "Retry") compiler.retry();
    else if (name === "Answer") yield* Effect.promise(async () => worker?.answer());
    else if (name === "Crash" || name === "CrashIdle") worker?.crash();
    else if (name === "Timeout") {
      yield* TestClock.adjust(`${BELOW_LIMIT * factor} seconds`);
      expect(HeldWorker.current).toBe(worker);
      yield* TestClock.adjust(`${(ABOVE_LIMIT - BELOW_LIMIT) * factor} seconds`);
      expect(HeldWorker.current).not.toBe(worker);
    } else if (name === "SelectInMap") {
      const { sheet } = compiler.compiled();
      if (sheet) cursor.select({ node: nodeNamed(sheet, `r${register}`), field: -1 });
    } else if (name === "SelectInSource") {
      cursor.selectAt(document.text().indexOf(registerText(register)) + 8);
    }
    yield* Effect.promise(() => Bun.sleep(0));
  });

  function state() {
    const { sheet, issues, revision, progress } = compiler.compiled();
    const { selected } = cursor;
    return {
      rev: document.view().revision,
      worker: HeldWorker.current?.isBusy ?? false,
      map: { regs: registersOf(sheet), blank: !sheet || sheet.size === 0 },
      issues: { rev: revision, any: issues.length > 0 },
      progress,
      selected: selected && sheet ? sheet.name(selected.node) : undefined,
    };
  }

  return { perform, state };
});

function expected({ rev, worker, map, issues, progress, sel }: Step) {
  return {
    rev,
    worker: worker.at === "busy" || worker.at === "stuck",
    map: { regs: map.regs.toSorted((one, two) => one - two), blank: map.blank },
    issues,
    progress,
    selected: map.regs.includes(sel) ? `r${sel}` : undefined,
  };
}

const replay = Effect.fnUntraced(function* (steps: readonly Step[]) {
  const { perform, state } = yield* startReplay;
  let before = steps[0];
  for (const [index, step] of steps.entries()) {
    if (before) yield* perform(step, before);
    before = step;
    // The real loop sends at once, so the state before that is not visible.
    if (step.work && !["busy", "stuck"].includes(step.worker.at)) continue;
    const path = steps
      .slice(0, index + 1)
      .map(({ step: [name, register] }) => `${name} ${register}`);
    expect({ path, ...state() }).toEqual({ path, ...expected(step) });
  }
});

beforeAll(() => HeldWorker.install());
afterAll(() => HeldWorker.remove());

const seed = Number(process.env.SEED ?? 1);

test("the loop and the selection do what the model says", async () => {
  const traces = decodeTraces(await tracesOf("Compile", { seed, count: 300, depth: 60 }));
  const seen = new Set(traces.flat().map(({ step: [name] }) => name));
  expect([...seen].toSorted()).toEqual([
    "Answer",
    "Break",
    "Clear",
    "Crash",
    "CrashIdle",
    "Fill",
    "FillBroken",
    "Hang",
    "Init",
    "Insert",
    "Remove",
    "Repair",
    "Retry",
    "SelectInMap",
    "SelectInSource",
    "Send",
    "Timeout",
  ]);
  for (const trace of traces) {
    await Effect.runPromise(replay(trace).pipe(Effect.scoped, Effect.provide(TestClock.layer())));
  }
}, 60_000);
