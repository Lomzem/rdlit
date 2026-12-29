import { expect, test } from "bun:test";
import { Effect, Queue, Schema } from "effect";
import { startCompiler, type FieldEnums, type MapEdit, type Declared } from "#features/compile";
import { documentOf } from "../support/document.ts";
import { enumEdit } from "../support/enums.ts";
import { withSharedWorker } from "../support/shared-worker.ts";
import { tracesOf } from "./traces.ts";

const TEXT = `enum mode_e { run = 0; idle = 2; };
addrmap top { reg { field { encode = mode_e; } F[2]; } R; };`;
const Step = Schema.Struct({
  step: Schema.Literals([
    "Init",
    "unset",
    "0",
    "1",
    "2",
    "run",
    "idle",
    "Renumber",
    "Undo",
    "Redo",
  ]),
  history: Schema.Array(Schema.Struct({ run: Schema.Int })),
  position: Schema.Int,
  field: Schema.Struct({ source: Schema.Literals(["", "run", "idle"]), value: Schema.Int }),
});
type Step = typeof Step.Type;
const decode = Schema.decodeUnknownSync(Schema.Array(Schema.Array(Step)));

function editFor(
  step: Exclude<Step["step"], "Init" | "Undo" | "Redo">,
  run: bigint,
  enums: FieldEnums,
  at: Declared,
): MapEdit {
  if (step === "Renumber") {
    const to = {
      name: "mode_e",
      members: [
        { name: "run", was: "run", value: run },
        { name: "idle", was: "idle", value: 2n },
      ],
    };
    return enumEdit(enums.sheet, () => at, { field: enums.at, to, enums });
  }
  if (step === "run" || step === "idle") {
    const value = enums.resetChoices.find(({ name }) => name === step);
    if (!value) throw new Error(`Missing mode_e::${step}`);
    return { kind: "reset", at, value };
  }
  return { kind: "reset", at, value: step === "unset" ? undefined : BigInt(step) };
}

const replay = Effect.fnUntraced(function* (trace: readonly Step[]) {
  const document = yield* documentOf(TEXT);
  const answers = yield* Queue.unbounded<FieldEnums>();
  let previous: FieldEnums | undefined;
  const compiler = yield* startCompiler(
    document,
    ({ sheet, enums }) => {
      if (enums && enums.sheet === sheet && enums !== previous) Queue.offerUnsafe(answers, enums);
    },
    () => ({ about: "enums", places: [0] }),
  );

  const texts: string[] = [];
  const path: string[] = [];
  for (const { step, history, position, field } of trace) {
    path.push(step);
    const current = history[position - 1];
    if (!current) throw new Error("Missing source version");
    const run = BigInt(current.run);
    if (step === "Undo") document.undo();
    else if (step === "Redo") document.redo();
    else if (step !== "Init") {
      if (!previous) throw new Error("Missing enum choices");
      const at = compiler.declared(previous.at);
      if (!at) throw new Error("Missing field F");
      compiler.change([editFor(step, run, previous, at)], () => undefined);
      yield* compiler.changed;
    }

    expect(document.view()).toMatchObject({
      revision: path.length - 1,
      canUndo: position > 1,
      canRedo: position < history.length,
    });
    compiler.ask();
    previous = yield* Queue.take(answers);
    const { reset, resetSource } = previous.sheet.field(0, 0);
    const choices = previous.resetChoices.map(({ name, value }) => [name, value]);
    expect({ path, reset, resetSource, choices }).toEqual({
      path,
      reset: field.value === -1 ? undefined : BigInt(field.value),
      resetSource: field.source === "" ? "" : `mode_e::${field.source}`,
      choices: [
        ["run", run],
        ["idle", 2n],
      ],
    });
    if (step === "Undo" || step === "Redo") expect(texts[position]).toBe(document.text());
    else texts[position] = document.text();
  }
});

test("enum reset traces preserve the source and value through edits, undo and redo", async () => {
  const traces = decode(await tracesOf("Resets", { seed: 1, count: 32, depth: 12 }));
  const paths = traces.map((trace) => trace.map(({ step }) => step).join(" "));
  for (const pair of ["0 run", "run 0", "run Renumber", "0 Renumber", "Undo Redo"]) {
    expect(paths.some((path) => path.includes(pair))).toBe(true);
  }
  for (const trace of traces)
    await withSharedWorker(() => Effect.runPromise(Effect.scoped(replay(trace))));
}, 30_000);
