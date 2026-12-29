import { afterAll, beforeAll, expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { MapState } from "#features/map";
import { startBoxes } from "../support/boxes.ts";
import { documentOf } from "../support/document.ts";
import { HeldWorker } from "../support/held-worker.ts";
import { tracesOf } from "./traces.ts";

const TEXT = `addrmap top {
  reg { field { sw = rw; } F; } A @ 0x0;
  reg { field { sw = rw; } F; } B @ 0x10;
};`;
const Step = Schema.Struct({
  step: Schema.Literals([
    "New",
    "Open",
    "Reload",
    "Paste",
    "Empty",
    "Denied",
    "Show",
    "Hide",
    "Add",
    "Type",
    "Reject",
    "Enter",
    "Escape",
    "Commit",
    "Undo",
  ]),
  rows: Schema.Array(Schema.String),
  after: Schema.Literals([0, 1, 2]),
  draft: Schema.Literals(["none", "default", "name", "address", "fixed"]),
  slots: Schema.Array(Schema.Int),
  pending: Schema.Int,
});
type Step = typeof Step.Type;
const decode = Schema.decodeUnknownSync(Schema.Array(Schema.NonEmptyArray(Step)));

beforeAll(() => HeldWorker.install());
afterAll(() => HeldWorker.remove());

const answer = Effect.gen(function* () {
  yield* Effect.promise(() => Bun.sleep(0));
  yield* Effect.promise(async () => HeldWorker.current?.answer());
  yield* Effect.promise(() => Bun.sleep(0));
});

function mapOf({
  shown,
  arranging,
  editing,
  compiler,
  undo,
}: Effect.Success<ReturnType<typeof startBoxes>>) {
  return new MapState({
    get sheet() {
      return shown.sheet;
    },
    get selected() {
      return shown.selected;
    },
    arranging,
    editing,
    open: false,
    canEdit: true,
    source: "closed",
    comparison: undefined,
    broken: new Set(),
    strips: [],
    panelStrips: [],
    hasPanel: false,
    declaration: () => "",
    enumsOf: () => undefined,
    ask: compiler.ask,
    undo,
    select: () => {
      throw new Error("Unexpected selection");
    },
    closeRegister: () => {
      throw new Error("Unexpected close");
    },
  });
}

function slotsOf({ rows }: MapState) {
  if (!rows) throw new Error("Missing map");
  const places = Array.from({ length: rows.length + 1 }, (_, i) => i);
  return places.filter((i) => rows.top(i) > (i === 0 ? 0 : rows.bottom(i - 1)));
}

const replay = Effect.fnUntraced(function* (trace: readonly [Step, ...Step[]]) {
  const text = trace[0].rows.length ? TEXT : "";
  const document = yield* documentOf(text);
  const boxes = yield* startBoxes(document);
  const { arranging, shown, compiler, undo } = boxes;
  const map = mapOf(boxes);
  // The browser supplies the height of the form. MapState decides where it fits.
  map.insertHeight = 48;
  yield* answer;

  for (const { step, after, draft, pending, rows, slots } of trace) {
    const typed = {
      name: draft === "name" ? "!" : "DATA",
      address: draft === "address" ? "?" : "40",
    };
    if (step === "Add") {
      const selected = rows[after - 1];
      if (selected) boxes.select(selected, "");
      arranging.askRegister();
    } else if (step === "Type") arranging.answer(typed);
    else if (step === "Reject" || step === "Enter")
      yield* Effect.promise(() => arranging.addRegister());
    else if (step === "Escape") {
      expect(arranging.cancel()).toBe(true);
      yield* answer;
    } else if (step === "Commit") yield* answer;
    else if (step === "Undo") {
      undo();
      yield* answer;
    }
    const { sheet } = shown;
    if (!sheet) throw new Error("Missing sheet");
    expect(sheet.membersOf(-1).map((node) => sheet.name(node))).toEqual([...rows]);
    expect(slotsOf(map)).toEqual([...slots]);
    if (draft === "none") expect(arranging.prompt).toBeUndefined();
    else {
      expect(map.showsStrip).toBe(false);
      expect(arranging.prompt).toMatchObject({ kind: "add", after: after - 1 });
      if (draft !== "default") expect(arranging.prompt).toMatchObject(typed);
    }
    if (step === "Reject") expect(arranging.wrong).toMatchObject({ wrong: draft });
    else expect(arranging.wrong).toBeUndefined();
    expect(arranging.isBusy).toBe(pending === 1);
    expect(compiler.compiled().hasPending).toBe(pending === 1);
    expect(document.view().canUndo).toBe(step === "Commit");
    if (step === "Commit") {
      expect(document.view().revision).toBe(1);
      const defaults = [0n, 4n, 20n] as const;
      expect(sheet.address(after)).toBe(rows[after] === "DATA" ? 0x40n : defaults[after]);
    } else expect(document.text()).toBe(text);
  }
});

test("one inline draft survives a refusal, cancels or commits once, and undoes in one step", async () => {
  const traces = decode(await tracesOf("Creation", { seed: 1, count: 48, depth: 18 }));
  const paths = traces.map((trace) => trace.map(({ step }) => step).join(" "));
  for (const path of [
    "Reject Escape",
    "Reject Type Enter",
    "Enter Escape",
    "Enter Enter Commit Undo",
  ]) {
    expect(paths.some((seen) => seen.includes(path))).toBe(true);
  }
  const commits = traces.flat().filter(({ step }) => step === "Commit");
  expect(new Set(commits.map(({ after }) => after))).toEqual(new Set([0, 1, 2]));
  for (const trace of traces) await Effect.runPromise(Effect.scoped(replay(trace)));
}, 30_000);
