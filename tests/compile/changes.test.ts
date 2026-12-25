import { afterAll, beforeAll, expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { startCompiler, type Base, type Comparison } from "#features/compile";
import { documentOf } from "../support/document.ts";
import { HeldWorker } from "../support/held-worker.ts";
import { tracesOf } from "./traces.ts";

const Values = Schema.Struct({ val: Schema.Int, base: Schema.Int });
const Step = Schema.Struct({
  step: Schema.Tuple([Schema.String, Schema.Array(Schema.Int)]),
  text: Schema.Struct({ val: Schema.Int, rev: Schema.Int, broken: Schema.Boolean }),
  want: Schema.Array(Schema.Int),
  fails: Schema.Array(Schema.Int),
  cmp: Schema.Array(Values),
  queue: Schema.Array(Schema.Struct({ id: Schema.Int })),
  page: Schema.Struct({ val: Schema.Int }),
  progress: Schema.Literals(["reading", "ready", "stopped"]),
  open: Schema.Boolean,
  worker: Schema.Struct({ at: Schema.Literals(["none", "idle", "busy", "dead"]) }),
});
type Step = typeof Step.Type;
const decodeTraces = Schema.decodeUnknownSync(Schema.Array(Schema.Array(Step)));

const NONE = -1;
const MOST_ON_BASE = 2;
const HEAD = "addrmap top {\n  reg {\n    field { sw = rw; hw = r; } A[8] = ";
const FAULT = "  bogus = 1;\n";

function textOf(value: number, isBroken = false) {
  return `${HEAD}${value};\n  } R;\n${isBroken ? FAULT : ""}};\n`;
}

function ascending(numbers: readonly number[]) {
  return numbers.toSorted((one, two) => one - two);
}

/** The two values that a comparison tells, or the one that both texts have. */
function valuesIn(comparison: Comparison) {
  if (comparison.size === 0) return "equal";
  return comparison
    .row(0)
    .differences.flatMap(({ old, now }) => [old, now])
    .map(Number);
}

/** The real loop, document and library. Only the Worker is held. */
const startReplay = Effect.gen(function* () {
  const document = yield* documentOf(textOf(10));
  const compiler = yield* startCompiler(document, () => undefined);
  /** The older texts by their value. */
  const bases = new Map<number, Base>();
  const baseOf = (value: number) => {
    const base = bases.get(value) ?? { name: `${value}`, text: textOf(value) };
    bases.set(value, base);
    return base;
  };

  /** Leaves the declaration, so that an edit of the map still finds it. */
  function type(value: number, isBroken: boolean) {
    const text = document.text();
    const fault = text.indexOf(FAULT);
    const hasFault = fault >= 0;
    const end = text.length - "};\n".length;
    // Each change counts in the text after the one before it, so the last place comes first.
    const changes = [
      ...(hasFault && !isBroken ? [{ from: fault, to: fault + FAULT.length, insert: "" }] : []),
      ...(!hasFault && isBroken ? [{ from: end, to: end, insert: FAULT }] : []),
      { from: HEAD.length, to: text.indexOf(";", HEAD.length), insert: `${value}` },
    ];
    document.edit(changes);
  }

  /** An edit writes the number that the model gives to it. */
  function edit(id: number) {
    const at = compiler.declared({ node: 0, field: 0 });
    if (!at) throw new Error("The text has no register");
    compiler.change([{ kind: "reset", at, value: BigInt(50 + id) }], () => undefined);
  }

  function revert(value: number) {
    const comparison = compiler.compiled().reviewed.get(baseOf(value))?.comparison;
    const reverting = comparison?.revertOf(0, 0);
    const at = reverting && compiler.declared(reverting.declaration);
    if (!at) throw new Error("The page shows no difference to take back");
    compiler.change([{ ...reverting.edit, at }], () => undefined);
  }

  const perform = Effect.fnUntraced(function* ({ step: [name, values], text, queue }: Step) {
    const worker = HeldWorker.current;
    if (name === "Type" || name === "Break") type(text.val, text.broken);
    else if (name === "Choose") compiler.compareWith(ascending(values).map(baseOf));
    else if (name === "Edit") edit(queue.at(-1)?.id ?? NONE);
    else if (name === "Revert") revert(values[0] ?? NONE);
    else if (name === "Answer") yield* Effect.promise(async () => worker?.answer());
    else if (name === "Crash" || name === "CrashIdle") worker?.crash();
    yield* Effect.promise(() => Bun.sleep(0));
  });

  function state() {
    const { progress, hasPending, sheet, reviewed } = compiler.compiled();
    const compared = Array.from(reviewed, ([{ name }, { comparison, issues }]) => [
      Number(name),
      comparison ? valuesIn(comparison) : issues.map(({ message }) => message).join(),
    ]);
    return {
      rev: document.view().revision,
      text: document.text(),
      map: Number(sheet?.field(0, 0).reset),
      progress,
      hasPending,
      isBusy: HeldWorker.current?.isBusy ?? false,
      compared: compared.filter(([, found]) => found !== ""),
    };
  }

  // The model starts with a map.
  yield* Effect.promise(() => Bun.sleep(0));
  yield* Effect.promise(async () => HeldWorker.current?.answer());
  yield* Effect.promise(() => Bun.sleep(0));
  return { perform, state };
});

function expected({ text, want, fails, cmp, queue, page, progress, worker }: Step) {
  const compared = ascending(want).map((base) => {
    const { val } = cmp[base - 1] ?? { val: NONE };
    if (val !== NONE) return [base, val === base ? "equal" : [base, val]];
    return [base, (fails[base - 1] ?? 0) >= MOST_ON_BASE ? "Compiler stopped" : ""];
  });
  return {
    rev: text.rev,
    text: textOf(text.val, text.broken),
    map: page.val,
    progress,
    hasPending: queue.length > 0,
    isBusy: worker.at === "busy",
    compared: compared.filter(([, found]) => found !== ""),
  };
}

const replay = Effect.fnUntraced(function* (steps: readonly Step[]) {
  const { perform, state } = yield* startReplay;
  for (const [index, step] of steps.entries()) {
    yield* perform(step);
    // The real loop sends at once, so the state before that is not visible.
    if (step.open && step.worker.at !== "busy") continue;
    const path = steps
      .slice(0, index + 1)
      .map(({ step: [name, values] }) => `${name} ${values.join()}`);
    expect({ path, ...state() }).toEqual({ path, ...expected(step) });
  }
});

beforeAll(() => HeldWorker.install({ isShared: false }));
afterAll(() => HeldWorker.remove());

const seed = Number(process.env.SEED ?? 1);

test("each older text has its own comparison, and a revert takes back what the user saw", async () => {
  const count = Number(process.env.COUNT ?? 150);
  const traces = decodeTraces(await tracesOf("Changes", { seed, count, depth: 50 }));
  const seen = new Set(traces.flat().map(({ step: [name] }) => name));
  expect([...seen].toSorted()).toEqual([
    "Answer",
    "Break",
    "Choose",
    "Crash",
    "CrashIdle",
    "Edit",
    "Init",
    "Revert",
    "Send",
    "Type",
  ]);
  for (const trace of traces) await Effect.runPromise(Effect.scoped(replay(trace)));
}, 60_000);
