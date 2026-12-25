import { afterAll, beforeAll, expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { TestClock } from "effect/testing";
import { startCompiler, type Compiler, type Settle, type Sheet } from "#features/compile";
import { Editing } from "#features/edit";
import { Cursor } from "#features/selection";
import { documentOf } from "../support/document.ts";
import { HeldWorker } from "../support/held-worker.ts";
import { nodeNamed } from "../support/sheet.ts";
import { Shown } from "../support/shown.svelte.ts";
import { tracesOf } from "./traces.ts";

const None = -100;
const Values = Schema.Array(Schema.Int);
const Step = Schema.Struct({
  step: Schema.Tuple([Schema.String, Schema.Int]),
  rev: Schema.Int,
  text: Values,
  draft: Schema.Struct({ reg: Schema.Int, value: Schema.Int, refused: Schema.Boolean }),
  sel: Schema.Int,
  asked: Schema.Struct({ rev: Schema.Int }),
  work: Schema.Boolean,
  map: Schema.Struct({ text: Values }),
  progress: Schema.Literals(["reading", "ready", "stopped"]),
  ended: Schema.Array(Schema.Struct({ value: Schema.Int, how: Schema.String })),
});
type Step = typeof Step.Type;
const decodeTraces = Schema.decodeUnknownSync(Schema.Array(Schema.Array(Step)));

/** What the source writes has a number below zero in the model. */
function written(value: number) {
  return value < 0 && value !== None ? 100 - value : value;
}

/** All registers have one type, so a value stands in an assignment to one use of it. */
function assignment(register: number, value: number) {
  return `r${register}.load->reset = ${value};\n`;
}

function registerText(register: number, value: number) {
  return `  queue_t r${register} @ 0x${register * 4};\n  ${assignment(register, value)}`;
}

const START = "addrmap top {\n";
/** The library takes no map without a register. */
const END = "  queue_t always @ 0x0;\n};\n";
const TYPE = "reg queue_t { field { sw = rw; hw = r; } load[8] = 0; };\n";

function valuesOf(names: readonly string[], valueOf: (name: string) => number | undefined) {
  return names.map((name) => valueOf(name) ?? None);
}

function valueIn(text: string, name: string) {
  const value = new RegExp(`${name}\\.load->reset = (\\d+);`, "u").exec(text)?.[1];
  return value === undefined ? undefined : Number(value);
}

function valueOn(sheet: Sheet | undefined, name: string) {
  const node = sheet ? nodeNamed(sheet, name) : -1;
  return sheet && node >= 0 ? Number(sheet.field(node, 0).reset) : undefined;
}

const NAMES = ["r1", "r2"];
const FIELD = 0;

/** The real document, loop, selection and boxes, joined as `session.svelte.ts` does it. */
const startReplay = Effect.gen(function* () {
  const text = TYPE + START + registerText(1, 0) + registerText(2, 0) + END;
  const document = yield* documentOf(text);
  const ended: Step["ended"][number][] = [];
  const shown = new Shown();
  const update = () => {
    if (shown.selected && !cursor.selected) editing.follow(shown.selected, undefined);
    shown.selected = cursor.selected;
  };
  const cursor = new Cursor(document, () => compiler);
  const compiler: Compiler = yield* startCompiler(document, ({ sheet }) => {
    if (sheet !== shown.sheet) {
      const before = shown.selected;
      shown.sheet = sheet;
      cursor.renew();
      if (before) editing.follow(before, cursor.selected);
    }
    update();
  });
  document.subscribe(update);

  /** Notes how each value ends. */
  function change(...[edits, settle]: Parameters<typeof compiler.change>) {
    const [edit] = edits;
    const value = edit?.kind === "reset" ? Number(edit.value) : None;
    const noted: Settle = (refusal) => {
      ended.push({ value, how: refusal === undefined ? "done" : "refused" });
      settle(refusal);
    };
    const drop = compiler.change(edits, noted);
    return () => {
      const isDropped = drop();
      if (isDropped) ended.push({ value, how: "dropped" });
      return isDropped;
    };
  }

  const editing: Editing = new Editing({
    sheet: () => shown.sheet,
    selected: () => shown.selected,
    addressOf: (node) => shown.sheet?.address(node) ?? 0n,
    canEdit: () => true,
    declared: (declaration) => compiler.declared(declaration),
    change,
    preview: () => undefined,
    focus: () => undefined,
    refuse: () => undefined,
  });

  const box = { field: FIELD, key: "reset" } as const;

  function replace(old: string, next: string) {
    const from = document.text().indexOf(old);
    document.edit([{ from, to: from + old.length, insert: next }]);
  }

  const perform = Effect.fnUntraced(function* (step: Step, before: Step) {
    const [name, register] = step.step;
    const value = valueIn(document.text(), `r${register}`) ?? 0;
    const worker = HeldWorker.current;
    if (name === "Type") {
      const { sheet } = shown;
      if (sheet) cursor.select({ node: nodeNamed(sheet, `r${register}`), field: FIELD });
      shown.selected = cursor.selected;
      editing.type(box, String(step.draft.value));
    } else if (name === "Commit") editing.commit();
    else if (name === "Undo") {
      if (!editing.cancel() && !editing.dropLast()) document.undo();
    } else if (name === "Write") {
      const next = written(-before.rev - 1);
      replace(assignment(register, value), assignment(register, next));
    } else if (name === "Remove") replace(registerText(register, value), "");
    // A new one before the others would change the place of an override in a list of them.
    else if (name === "Add") replace(START, START + registerText(register, 0));
    else if (name === "Answer") yield* Effect.promise(async () => worker?.answer());
    else if (name === "Crash") worker?.crash();
    yield* Effect.promise(() => Bun.sleep(0));
  });

  function state(): Omit<ReturnType<typeof expected>, "path"> {
    const { progress } = compiler.compiled();
    const { sheet, selected } = shown;
    return {
      rev: document.view().revision,
      text: valuesOf(NAMES, (name) => valueIn(document.text(), name)),
      map: valuesOf(NAMES, (name) => valueOn(sheet, name)),
      progress,
      draft: editing.textIn(box),
      isRefused: editing.isWrong(box),
      selected: selected && sheet ? sheet.name(selected.node) : undefined,
      ended,
      isBusy: HeldWorker.current?.isBusy ?? false,
    };
  }

  // The model starts with a map.
  yield* Effect.promise(() => Bun.sleep(0));
  yield* Effect.promise(async () => HeldWorker.current?.answer());
  yield* Effect.promise(() => Bun.sleep(0));
  return { perform, state };
});

function expected({ rev, text, map, progress, draft, sel, ended, asked }: Step) {
  return {
    rev,
    text: text.map(written),
    map: map.text.map(written),
    progress,
    draft: draft.reg === None ? undefined : String(draft.value),
    isRefused: draft.refused,
    selected: sel === None ? undefined : `r${sel}`,
    ended,
    isBusy: asked.rev !== None,
  };
}

const replay = Effect.fnUntraced(function* (steps: readonly Step[]) {
  const { perform, state } = yield* startReplay;
  let before = steps[0];
  for (const [index, step] of steps.entries()) {
    if (before) yield* perform(step, before);
    before = step;
    // The real loop sends at once, so the state before that is not visible.
    if (step.work && step.asked.rev === None) continue;
    const path = steps
      .slice(0, index + 1)
      .map(({ step: [name, register] }) => `${name} ${register}`);
    expect({ path, ...state() }).toEqual({ path, ...expected(step) });
  }
});

beforeAll(() => HeldWorker.install());
afterAll(() => HeldWorker.remove());

const seed = Number(process.env.SEED ?? 1);

test("a value goes from its box to the text as the model says", async () => {
  const traces = decodeTraces(await tracesOf("Edits", { seed, count: 300, depth: 60 }));
  const seen = new Set(traces.flat().map(({ step: [name] }) => name));
  expect([...seen].toSorted()).toEqual([
    "Add",
    "Answer",
    "Commit",
    "Crash",
    "Init",
    "Remove",
    "Send",
    "Type",
    "Undo",
    "Write",
  ]);
  for (const trace of traces) {
    await Effect.runPromise(replay(trace).pipe(Effect.scoped, Effect.provide(TestClock.layer())));
  }
}, 60_000);
