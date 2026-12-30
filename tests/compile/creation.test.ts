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
    "RejectRepeat",
    "Enter",
    "Repeat",
    "Refuse",
    "Escape",
    "Commit",
    "Away",
    "Dismiss",
    "Undo",
  ]),
  rows: Schema.Array(Schema.String),
  after: Schema.Literals([0, 1, 2]),
  draft: Schema.Literals(["none", "default", "name", "address", "fixed", "next"]),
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
  let writable = true;
  let focused = true;
  const boxes = yield* startBoxes(
    {
      ...document,
      edit: (changes) => writable && document.edit(changes),
    },
    { followOpen: true },
  );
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
    else if (
      step === "Reject" ||
      step === "Enter" ||
      step === "Repeat" ||
      step === "RejectRepeat"
    ) {
      const again = step === "Repeat" || step === "RejectRepeat" ? () => focused : undefined;
      yield* Effect.promise(() => arranging.addRegister(again));
    } else if (step === "Escape" || step === "Dismiss") {
      expect(arranging.cancel()).toBe(true);
      yield* answer;
    } else if (step === "Commit" || step === "Away" || step === "Refuse") {
      focused = step !== "Away";
      writable = step !== "Refuse";
      yield* answer;
      if (!writable) expect(arranging.error).toBeDefined();
      writable = true;
    } else if (step === "Undo") {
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
      expect(arranging.prompt).toMatchObject({
        kind: "add",
        after: draft === "next" ? after : after - 1,
      });
      if (draft !== "default" && draft !== "next") expect(arranging.prompt).toMatchObject(typed);
    }
    if (step === "Commit") expect(shown.selected).toMatchObject({ node: after, field: -1 });
    if (step === "Away" && after > 0) expect(shown.selected?.node).toBe(after - 1);
    if (draft === "next") {
      expect(arranging.prompt).toMatchObject({ name: `REG_${rows.length}` });
      expect(map.atAxis).toBe(false);
    }
    if (step === "Reject" || step === "RejectRepeat")
      expect(arranging.wrong).toMatchObject({ wrong: draft });
    else expect(arranging.wrong).toBeUndefined();
    expect(arranging.isBusy).toBe(pending === 1);
    expect(compiler.compiled().hasPending).toBe(pending === 1);
    const committed = step === "Commit" || step === "Away" || step === "Dismiss";
    expect(document.view().canUndo).toBe(committed);
    if (committed) {
      expect(document.view().revision).toBe(1);
      const defaults = [0n, 4n, 20n] as const;
      expect(sheet.address(after)).toBe(rows[after] === "DATA" ? 0x40n : defaults[after]);
    } else expect(document.text()).toBe(text);
  }
});

test("only the first submission can repeat after a commit with focus, and undo takes one step", async () => {
  const traces = decode(await tracesOf("Creation", { seed: 4, count: 48, depth: 18 }));
  const paths = traces.map((trace) => trace.map(({ step }) => step).join(" "));
  for (const path of [
    "Reject Escape",
    "RejectRepeat Type Repeat",
    "Enter Escape",
    "Enter Enter Commit Undo",
    "RejectRepeat",
    "Repeat Escape",
    "Repeat Refuse",
    "Repeat Away",
    "Enter Repeat Commit Undo",
    "Repeat Enter Commit Dismiss Undo",
  ]) {
    expect(paths.some((seen) => seen.includes(path))).toBe(true);
  }
  const commits = traces.flat().filter(({ draft }) => draft === "next");
  expect(new Set(commits.map(({ after }) => after))).toEqual(new Set([0, 1, 2]));
  for (const trace of traces) await Effect.runPromise(Effect.scoped(replay(trace)));
}, 30_000);

const FieldStep = Schema.Struct({
  step: Schema.Literals([
    "AddField",
    "TypeField",
    "LeaveField",
    "TakeField",
    "CancelField",
    "LateField",
    "RefuseField",
  ]),
  field: Schema.Literals(["none", "default", "draft"]),
  pending: Schema.Int,
});

const replayField = Effect.fnUntraced(function* (trace: readonly (typeof FieldStep.Type)[]) {
  const document = yield* documentOf(TEXT);
  let writable = true;
  const { arranging, editing, shown, select, compiler } = yield* startBoxes(
    {
      ...document,
      edit: (changes) => writable && document.edit(changes),
    },
    { followOpen: true },
  );
  yield* answer;
  select("A", "");
  for (const { step, field, pending } of trace) {
    if (step === "AddField") {
      arranging.addField(true);
      yield* Effect.promise(() => Bun.sleep(0));
      expect(HeldWorker.current?.isBusy).toBe(true);
    } else if (step === "TypeField") {
      expect(arranging.typeFieldName(0, "X", false)).toBe(true);
    } else if (step === "LeaveField") arranging.leaveFieldName();
    else if (step === "CancelField") expect(arranging.cancel()).toBe(true);
    else {
      writable = step !== "RefuseField";
      yield* answer;
    }
    expect(compiler.compiled().hasPending).toBe(pending === 1);
    expect(arranging.isBusy).toBe(pending === 1);
    expect(shown.sheet?.fields(0).map(({ name }) => name)).toEqual(
      field === "none" ? ["F"] : ["FIELD_1", "F"],
    );
    expect(editing.hasDraft).toBe(field === "draft");
    expect(editing.textIn({ field: 0, key: "field" })).toBe(field === "draft" ? "X" : undefined);
    if (field === "none") expect(document.text()).toBe(TEXT);
    else {
      expect(document.view().revision).toBe(1);
      const left = trace.some((state) => state.step === "LeaveField");
      expect(shown.selected).toMatchObject({ node: 0, field: left ? -1 : 0 });
    }
  }
});

test("a name typed before the Worker replies belongs only to the accepted field", async () => {
  const states = await tracesOf("Creation", {
    config: "CreationField",
    seed: 1,
    count: 192,
    depth: 5,
  });
  const traces = Schema.decodeUnknownSync(Schema.Array(Schema.NonEmptyArray(FieldStep)))(states);
  const paths = new Map(traces.map((trace) => [trace.map(({ step }) => step).join(" "), trace]));
  for (const end of ["TakeField", "CancelField LateField", "RefuseField", "LeaveField TakeField"])
    expect(paths.has(`AddField TypeField ${end}`)).toBe(true);
  for (const trace of paths.values()) await Effect.runPromise(Effect.scoped(replayField(trace)));
}, 30_000);
