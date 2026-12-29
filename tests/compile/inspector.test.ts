import { afterAll, beforeAll, expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { MapState } from "#features/map";
import { startBoxes } from "../support/boxes.ts";
import { documentOf } from "../support/document.ts";
import { HeldWorker } from "../support/held-worker.ts";
import { tracesOf } from "./traces.ts";

const TEXT = `addrmap top {
  reg {
    field { sw = rw; } low[0:0];
    field { sw = rw; } high[1:1];
  } CTRL;
};`;
const Step = Schema.Struct({
  step: Schema.Literals(["Init", "Select", "Show", "Edit", "Escape"]),
  selected: Schema.Int,
  panel: Schema.Literals(["closed", "register", "field"]),
  draft: Schema.Int,
  sent: Schema.Int,
});
const decode = Schema.decodeUnknownSync(Schema.Array(Schema.Array(Step)));

beforeAll(() => HeldWorker.install());
afterAll(() => HeldWorker.remove());

const answer = Effect.gen(function* () {
  yield* Effect.promise(() => Bun.sleep(0));
  yield* Effect.promise(async () => HeldWorker.current?.answer());
  yield* Effect.promise(() => Bun.sleep(0));
});

const replay = Effect.fnUntraced(function* (steps: readonly (typeof Step.Type)[]) {
  const document = yield* documentOf(TEXT);
  const { editing, arranging, shown, compiler, select } = yield* startBoxes(document);
  yield* answer;
  select("CTRL", "");
  const { sheet, selected } = shown;
  if (!sheet || !selected) throw new Error("Missing CTRL");
  const { node } = selected;
  const map = new MapState({
    sheet,
    editing,
    arranging,
    open: true,
    canEdit: true,
    source: "closed",
    get selected() {
      return shown.selected;
    },
    select: (at) => {
      select("CTRL", at.field < 0 ? "" : sheet.field(at.node, at.field).name);
      map.followSelection();
    },
    comparison: undefined,
    broken: new Set(),
    strips: [],
    panelStrips: [],
    hasPanel: false,
    declaration: () => "",
    enumsOf: () => undefined,
    ask: compiler.ask,
    undo: () => undefined,
    closeRegister: () => {
      throw new Error("Unexpected register close");
    },
  });

  const form = editing.enumeration;
  for (const { step, panel, selected: field, draft, sent } of steps) {
    if (step === "Select") {
      if (field < 0) yield* Effect.promise(() => map.focusRegister(node));
      else map.selectField(node, field);
    } else if (step === "Show" && panel !== "closed") {
      yield* Effect.promise(() => map.showProperties(panel));
    } else if (step === "Edit") {
      form.show(field, true);
      form.type({ row: -1, key: "name" }, "flag_e");
      form.type({ row: 0, key: "name" }, "off");
      form.type({ row: 1, key: "name" }, "on");
    } else if (step === "Escape") {
      yield* Effect.promise(() => map.escapeRegister());
    }
    expect(shown.selected?.field).toBe(field);
    const owner = panel === "register" ? -1 : field;
    expect(map.properties).toBe(panel === "closed" ? undefined : owner);
    expect(form.isOpen).toBe(draft >= 0);
    if (draft >= 0) expect(form.isFor(node, draft)).toBe(true);
    expect(compiler.compiled().hasPending).toBe(sent >= 0);
    if (sent >= 0) {
      yield* answer;
      expect(shown.sheet?.settings({ node, field: sent }).get("encode")).toBe("flag_e");
    }
  }
});

test("inspector traces submit enums to their original field and cancel them on Escape", async () => {
  const seed = Number(process.env.SEED ?? 1);
  const traces = decode(await tracesOf("Inspector", { seed, count: 50, depth: 20 }));
  expect(traces.some((trace) => trace.some(({ sent }) => sent >= 0))).toBe(true);
  expect(
    traces.some((trace) =>
      trace.some(({ step }, i) => step === "Escape" && trace[i - 1]?.step === "Edit"),
    ),
  ).toBe(true);
  for (const trace of traces) await Effect.runPromise(Effect.scoped(replay(trace)));
}, 30_000);
