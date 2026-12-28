import { afterAll, beforeAll, expect, test } from "bun:test";
import { Effect, Exit, Schema, Scope } from "effect";
import { TestClock } from "effect/testing";
import type { Arranging } from "#features/arrange";
import type { Declaration, MapEdit, Sheet } from "#features/compile";
import type { Editable } from "#features/documents";
import { startBoxes } from "../support/boxes.ts";
import { documentOf } from "../support/document.ts";
import { HeldWorker } from "../support/held-worker.ts";
import { fieldNamed, nodeNamed } from "../support/sheet.ts";
import { tracesOf } from "./traces.ts";

const None = -100;
const NO_FIELD = 0;
const Values = Schema.Array(Schema.Int);
const Step = Schema.Struct({
  step: Schema.Tuple([Schema.String, Schema.Int]),
  rev: Schema.Int,
  text: Values,
  draft: Schema.Struct({ reg: Schema.Int, value: Schema.Int, refused: Schema.Boolean }),
  sel: Schema.Int,
  queue: Schema.Array(Schema.Struct({ value: Schema.Int })),
  question: Schema.Boolean,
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

/** What the numbers of the model are in the text. */
interface Layout {
  readonly config: string;
  readonly start: string;
  /** What goes with a deletion. */
  readonly assignments: number;
  /** Before this, the text of a new one comes. */
  readonly head: string;
  readonly textOf: (number: number, value: number) => string;
  /** The value stands after this. */
  readonly before: (number: number) => string;
  readonly placeOf: (number: number) => { readonly register: string; readonly field: string };
  readonly remove: (arranging: Arranging, field: number) => void;
}

/** All registers have one type, so a value stands in an assignment to one use of it. */
const REGISTERS: Layout = {
  config: "Edits",
  assignments: 1,
  start: "reg queue_t { field { sw = rw; hw = r; } load[8] = 0; };\n",
  head: "addrmap top {\n",
  before: (register) => `r${register}.load->reset = `,
  textOf: (register, value) =>
    `  queue_t r${register} @ 0x${register * 4};\n  r${register}.load->reset = ${value};\n`,
  placeOf: (register) => ({ register: `r${register}`, field: "load" }),
  remove: (arranging) => {
    arranging.askDelete();
    arranging.delete();
  },
};

/** The number of a field changes when the one above it comes or goes. */
const FIELDS: Layout = {
  config: "EditsFields",
  assignments: 0,
  start: "",
  head: "addrmap top {\n  reg {\n",
  before: (field) => `f${field}[${field * 8 + 7}:${field * 8}] = `,
  textOf: (field, value) =>
    `    field { sw = rw; hw = r; } f${field}[${field * 8 + 7}:${field * 8}] = ${value};\n`,
  placeOf: (field) => ({ register: "form", field: `f${field}` }),
  remove: (arranging, field) => arranging.removeField(field),
};

/** The library takes no map without a register, and no register without a field. */
const ENDS: Readonly<Record<string, string>> = {
  Edits: "  queue_t always @ 0x0;\n};\n",
  EditsFields: "    field { sw = rw; hw = r; } always[0:0] = 0;\n  } form @ 0x0;\n};\n",
};

const NUMBERS = [1, 2];

/** The values that stand in the text now. */
function valuesOf(document: Editable, { before }: Layout) {
  const spanOf = (number: number) => {
    const start = document.text().indexOf(before(number));
    if (start < 0) return undefined;
    const from = start + before(number).length;
    return { from, to: document.text().indexOf(";", from) };
  };
  const valueIn = (number: number) => {
    const span = spanOf(number);
    return span ? Number(document.slice(span.from, span.to)) : None;
  };
  return { spanOf, valueIn };
}

function valueOn({ placeOf }: Layout, sheet: Sheet | undefined, number: number) {
  const { register, field } = placeOf(number);
  if (!sheet || nodeNamed(sheet, register) < 0) return None;
  const place = fieldNamed(sheet, register, field);
  return place.field < 0 ? None : Number(sheet.field(place.node, place.field).reset);
}

const startReplay = Effect.fnUntraced(function* (layout: Layout) {
  const { textOf, head, placeOf } = layout;
  const text = layout.start + head + textOf(1, 0) + textOf(2, 0) + (ENDS[layout.config] ?? "");
  const ended: Step["ended"][number][] = [];
  const document = yield* documentOf(text);
  const { spanOf, valueIn } = valuesOf(document, layout);
  let deletion = None;
  const numberOf = (edit: MapEdit | undefined) =>
    edit?.kind === "reset" ? Number(edit.value) : deletion;

  const onEnd = (edit: MapEdit | undefined, how: string) =>
    void ended.push({ value: numberOf(edit), how });

  /** A page starts with the document that storage kept, and has its own Worker. */
  const startPage = Effect.gen(function* () {
    const scope = yield* Scope.fork(yield* Effect.scope);
    const boxes = yield* Scope.provide(
      startBoxes(document, { onEnd, assignments: layout.assignments }),
      scope,
    );
    return { ...boxes, close: Scope.close(scope, Exit.void) };
  });
  let page = yield* startPage;
  let question = false;

  function replace(old: string, next: string) {
    const from = document.text().indexOf(old);
    document.edit([{ from, to: from + old.length, insert: next }]);
  }

  function select(number: number) {
    const { register, field } = placeOf(number);
    page.select(register, field);
  }

  /** The box of a value that the user sees at that field now. */
  function draftAt(number: number) {
    const { sheet } = page.shown;
    const { register, field } = placeOf(number);
    if (!sheet || nodeNamed(sheet, register) < 0) return undefined;
    const place = fieldNamed(sheet, register, field);
    const box = { field: place.field, key: "reset" } as const;
    const draft = page.shown.selected?.node === place.node ? page.editing.textIn(box) : undefined;
    return draft === undefined ? undefined : [number, draft, page.editing.isWrong(box)];
  }

  const reload = Effect.fnUntraced(function* (step: Step, before: Step) {
    question = page.compiler.compiled().hasPending || page.editing.hasTyped;
    yield* page.close;
    ended.push(...step.ended.slice(before.ended.length));
    page = yield* startPage;
  });

  /** A command can select a neighbour. The user goes back, so the model needs no order. */
  function remove(step: Step) {
    deletion = step.queue.at(-1)?.value ?? None;
    layout.remove(page.arranging, page.shown.selected?.field ?? -1);
    select(step.step[1]);
  }

  const perform = Effect.fnUntraced(function* (step: Step, before: Step) {
    const { editing, arranging } = page;
    const [name, number] = step.step;
    const worker = HeldWorker.current;
    if (name === "Type") {
      select(number);
      const field = page.shown.selected?.field ?? -1;
      editing.type({ field, key: "reset" }, String(step.draft.value));
    } else if (name === "Commit") editing.commit();
    else if (name === "Delete") remove(step);
    else if (name === "Cancel") arranging.cancel();
    else if (name === "Undo") page.undo();
    else if (name === "Reload") yield* reload(step, before);
    else if (name === "Write") {
      const span = spanOf(number);
      if (span) document.edit([{ ...span, insert: String(written(-before.rev - 1)) }]);
    } else if (name === "Remove") replace(textOf(number, valueIn(number)), "");
    // A new one before the others would change the place of an override in a list of them.
    else if (name === "Add") replace(head, head + textOf(number, 0));
    else if (name === "Answer") yield* Effect.promise(async () => worker?.answer());
    else if (name === "Crash") worker?.crash();
    yield* Effect.promise(() => Bun.sleep(0));
  });

  function state(): Omit<ReturnType<typeof expected>, "path"> {
    const { progress, hasPending } = page.compiler.compiled();
    const { sheet, selected } = page.shown;
    return {
      rev: document.view().revision,
      text: NUMBERS.map((number) => valueIn(number)),
      map: NUMBERS.map((number) => valueOn(layout, sheet, number)),
      progress,
      draft: draftAt(1) ?? draftAt(2),
      selected: selected && sheet ? nameOf(layout, sheet, selected) : undefined,
      ended,
      hasPending,
      question,
      isBusy: HeldWorker.current?.isBusy ?? false,
    };
  }

  // The model starts with a map.
  yield* Effect.promise(() => Bun.sleep(0));
  yield* Effect.promise(async () => HeldWorker.current?.answer());
  yield* Effect.promise(() => Bun.sleep(0));
  return { perform, state };
});

function nameOf(layout: Layout, sheet: Sheet, { node, field }: Declaration) {
  if (layout === REGISTERS || field < 0) return sheet.name(node);
  return `${sheet.name(node)} ${sheet.field(node, field).name}`;
}

function selectionOf(layout: Layout, sel: number) {
  if (sel === None) return undefined;
  const { register, field } = layout.placeOf(sel);
  return sel === NO_FIELD || layout === REGISTERS ? register : `${register} ${field}`;
}

function expected(layout: Layout, step: Step) {
  const { rev, text, map, progress, draft, sel, ended, queue, question, asked } = step;
  return {
    rev,
    text: text.map(written),
    map: map.text.map(written),
    progress,
    draft: draft.reg === None ? undefined : [draft.reg, String(draft.value), draft.refused],
    selected: selectionOf(layout, sel),
    ended,
    hasPending: queue.length > 0,
    question,
    isBusy: asked.rev !== None,
  };
}

const replay = Effect.fnUntraced(function* (layout: Layout, steps: readonly Step[]) {
  const { perform, state } = yield* startReplay(layout);
  let before = steps[0];
  for (const [index, step] of steps.entries()) {
    if (before) yield* perform(step, before);
    before = step;
    // The real loop sends at once, so the state before that is not visible.
    if (step.work && step.asked.rev === None) continue;
    const path = steps
      .slice(0, index + 1)
      .map(({ step: [name, register] }) => `${name} ${register}`);
    expect({ path, ...state() }).toEqual({ path, ...expected(layout, step) });
  }
});

beforeAll(() => HeldWorker.install());
afterAll(() => HeldWorker.remove());

const seed = Number(process.env.SEED ?? 1);

test.each([REGISTERS, FIELDS])(
  "the values of $config go to the text as the model says",
  async (layout) => {
    const { config } = layout;
    const traces = decodeTraces(await tracesOf("Edits", { seed, count: 300, depth: 60, config }));
    const seen = new Set(traces.flat().map(({ step: [name] }) => name));
    expect([...seen].toSorted()).toEqual([
      "Add",
      "Answer",
      "Cancel",
      "Commit",
      "Crash",
      "Delete",
      "Init",
      "Reload",
      "Remove",
      "Send",
      "Type",
      "Undo",
      "Write",
    ]);
    for (const trace of traces) {
      await Effect.runPromise(
        replay(layout, trace).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
      );
    }
  },
  60_000,
);
