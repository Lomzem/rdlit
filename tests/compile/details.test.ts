import { afterAll, beforeAll, expect, test } from "bun:test";
import { Effect, Schema } from "effect";
import { startBoxes } from "../support/boxes.ts";
import { documentOf } from "../support/document.ts";
import { HeldWorker } from "../support/held-worker.ts";
import { tracesOf } from "./traces.ts";

const Bits = Schema.Tuple([Schema.Int, Schema.Int]);
const Saved = Schema.Struct({
  regId: Schema.String,
  regName: Schema.String,
  regDesc: Schema.String,
  fieldId: Schema.String,
  fieldName: Schema.String,
  fieldDesc: Schema.String,
  bits: Bits,
});
const Step = Schema.Struct({
  step: Schema.Literals(["Init", "Type", "Cancel", "Apply", "Undo"]),
  msb0: Schema.Boolean,
  saved: Saved,
  undo: Schema.Array(Saved),
  key: Schema.Literals([
    "",
    "regId",
    "regName",
    "regDesc",
    "fieldId",
    "fieldName",
    "fieldDesc",
    "bits",
  ]),
  input: Schema.Union([Schema.String, Bits]),
  preview: Bits,
  error: Schema.Boolean,
});
type Step = typeof Step.Type;
const decode = Schema.decodeUnknownSync(Schema.Array(Schema.Array(Step)));
const boxes = {
  regId: { field: -1, key: "name" },
  regName: { field: -1, key: "displayName" },
  regDesc: { field: -1, key: "desc" },
  fieldId: { field: 1, key: "field" },
  fieldName: { field: 1, key: "displayName" },
  fieldDesc: { field: 1, key: "desc" },
  bits: { field: 1, key: "bits" },
} as const;

beforeAll(() => HeldWorker.install());
afterAll(() => HeldWorker.remove());

const answer = Effect.gen(function* () {
  yield* Effect.promise(() => Bun.sleep(0));
  yield* Effect.promise(async () => HeldWorker.current?.answer());
  yield* Effect.promise(() => Bun.sleep(0));
});

const replay = Effect.fnUntraced(function* (trace: readonly Step[]) {
  const reversed = trace[0]?.msb0;
  const source = `addrmap top {
    ${reversed ? "msb0;" : ""}
    reg {
      regwidth = 8;
      name = "Control";
      desc = "Control register";
      field { sw = rw; } HIGH[${reversed ? "0:1" : "7:6"}];
      field { sw = rw; name = "Lower"; desc = "Lower field"; } LOW[${reversed ? "6:7" : "1:0"}];
    } CTRL;
  };`;
  const document = yield* documentOf(source);
  const { editing, compiler, select, shown, undo } = yield* startBoxes(document);
  yield* answer;
  select("CTRL", "LOW");
  const texts = [source];
  const path: string[] = [];
  let revision = 0;
  for (const { step, saved, key, input, preview, error, undo: history } of trace) {
    const text = typeof input === "string" ? input : input.join(":");
    path.push(`${step} ${key} ${text}`.trim());
    const box = key === "" ? undefined : boxes[key];
    if (step === "Type" && box) {
      select(saved.regId, box.field < 0 ? "" : saved.fieldId);
      editing.type(box, text);
    } else if (step === "Cancel") expect(editing.cancel()).toBe(true);
    else if (step === "Apply") {
      expect(editing.commit()).toBe(!error);
      if (!error) {
        revision += 1;
        yield* answer;
        texts[history.length] = document.text();
      }
    } else if (step === "Undo") {
      undo();
      revision += 1;
      yield* answer;
    }

    expect(compiler.compiled().hasPending).toBe(false);
    expect(texts[history.length]).toBe(document.text());
    expect(document.view()).toMatchObject({ revision, canUndo: history.length > 0 });
    expect(editing.box).toEqual(box);
    if (box) expect(editing.textIn(box)).toBe(text);
    expect(editing.error).toBe(error ? "Overlaps HIGH" : undefined);
    const low = editing.register?.fields[1];
    expect([low?.msb, low?.lsb] as const).toEqual(preview);
    const { sheet } = shown;
    if (!sheet) throw new Error("Missing map");
    const reg = sheet.settings({ node: 0, field: -1 });
    const field = sheet.settings({ node: 0, field: 1 });
    const { msb, lsb, name } = sheet.field(0, 1);
    expect(sheet.field(0, 0)).toMatchObject({ name: "HIGH", msb: 7, lsb: 6 });
    expect({
      path,
      regId: sheet.name(0),
      regName: reg.get("name"),
      regDesc: reg.get("desc"),
      fieldId: name,
      fieldName: field.get("name"),
      fieldDesc: field.get("desc"),
      bits: [msb, lsb] as const,
    }).toEqual({ path, ...saved });
  }
});

test("inspector traces isolate each label, preview ranges and restore the source on undo", async () => {
  const traces = decode(await tracesOf("Details", { seed: 2, count: 40, depth: 24 }));
  const applied = new Set<string>();
  const ranges = new Set<string>();
  for (const trace of traces) {
    for (const [i, { step, error, msb0, saved }] of trace.entries()) {
      const before = trace[i - 1];
      if (step === "Apply" && before && !error) applied.add(before.key);
      if (before?.key === "bits" && step !== "Type") ranges.add(`${msb0} ${step} ${before.error}`);
      if (step === "Undo" && before?.saved.bits[0] !== saved.bits[0]) ranges.add(`${msb0} Undo`);
    }
    await Effect.runPromise(Effect.scoped(replay(trace)));
  }
  expect(applied).toEqual(new Set(Object.keys(boxes)));
  for (const reversed of [true, false]) {
    expect(ranges.has(`${reversed} Apply false`)).toBe(true);
    expect(ranges.has(`${reversed} Apply true`)).toBe(true);
    expect(ranges.has(`${reversed} Cancel false`)).toBe(true);
    expect(ranges.has(`${reversed} Undo`)).toBe(true);
  }
}, 30_000);
