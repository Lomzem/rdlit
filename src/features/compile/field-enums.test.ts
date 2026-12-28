import { afterAll, beforeAll, expect, test } from "bun:test";
import { Effect } from "effect";
import { documentOf } from "../../../tests/support/document.ts";
import { HeldWorker } from "../../../tests/support/held-worker.ts";
import { startCompiler, type Compiler } from "./compiler.ts";

beforeAll(() => HeldWorker.install());
afterAll(() => HeldWorker.remove());

const TEXT = `enum a_e { x = 0; };
addrmap top { reg { field { encode = a_e; } F[4]; } A; };
`;

/** Longer than the pause after which the compiler asks by itself. */
const pause = Effect.promise(() => Bun.sleep(220));
const step = Effect.promise(() => Bun.sleep(0));
const answer = Effect.andThen(
  Effect.promise(async () => HeldWorker.current?.answer()),
  step,
);
const isBusy = () => HeldWorker.current?.isBusy === true;

/** The first map is there, and the properties of its field are open. */
function withField(use: (compiler: Compiler, type: (text: string) => void) => Effect.Effect<void>) {
  const run = Effect.gen(function* () {
    const document = yield* documentOf(TEXT);
    const compiler = yield* startCompiler(
      document,
      () => undefined,
      () => ({ about: "enums", places: [0] }),
    );
    yield* step;
    yield* answer;
    yield* use(compiler, (text) => document.edit([{ from: 0, to: 0, insert: text }]));
  });
  return Effect.runPromise(Effect.scoped(run));
}

test("letters do not wait for the enums, which follow after a pause", () =>
  withField((compiler, type) =>
    Effect.gen(function* () {
      const enums = () => compiler.compiled().enums;
      compiler.ask();
      yield* step;
      yield* answer;
      expect(enums()?.choices).toEqual(["a_e"]);
      type("enum b_e { y = 0; };\n");
      yield* step;
      yield* answer;
      expect(isBusy()).toBe(false);
      const { sheet } = compiler.compiled();
      expect(sheet && enums()?.isOf(sheet, { node: 0, field: 0 })).toBe(true);
      expect(enums()?.choices).toEqual(["a_e"]);
      type("// one\n");
      yield* step;
      expect(isBusy()).toBe(true);
      yield* answer;
      yield* pause;
      yield* answer;
      expect(enums()?.choices).toEqual(["b_e", "a_e"]);
      yield* pause;
      expect(isBusy()).toBe(false);
    }),
  ));

test("a question right when a map comes does not wait for the pause", () => {
  const run = Effect.gen(function* () {
    let compiler: Compiler | undefined;
    compiler = yield* startCompiler(
      yield* documentOf(TEXT),
      ({ sheet, enums }) => {
        if (sheet && !enums) compiler?.ask();
      },
      () => ({ about: "enums", places: [0] }),
    );
    yield* step;
    yield* answer;
    yield* step;
    expect(isBusy()).toBe(true);
    yield* answer;
    expect(compiler.compiled().enums?.choices).toEqual(["a_e"]);
  });
  return Effect.runPromise(Effect.scoped(run));
});

test("a Worker that fails on the enums gets the text again, and the enums only if the user asks", () =>
  withField((compiler) =>
    Effect.gen(function* () {
      compiler.ask();
      yield* step;
      HeldWorker.current?.crash();
      yield* step;
      yield* answer;
      yield* pause;
      expect(isBusy()).toBe(false);
      expect(compiler.compiled()).toMatchObject({ progress: "ready", enums: undefined });
      compiler.ask();
      yield* step;
      yield* answer;
      expect(compiler.compiled().enums?.uses).toEqual([{ node: 0, field: 0 }]);
    }),
  ));

test("a new map after a Worker failure on the enums asks for them again", () => {
  const run = Effect.gen(function* () {
    const document = yield* documentOf(TEXT);
    const compiler = yield* startCompiler(
      document,
      () => undefined,
      () => ({ about: "enums", places: [0] }),
    );
    yield* step;
    yield* answer;
    compiler.ask();
    yield* step;
    HeldWorker.current?.crash();
    yield* step;
    yield* answer;
    yield* pause;
    expect(isBusy()).toBe(false);
    expect(compiler.compiled().enums).toBeUndefined();
    // A syntax error gives no new map, so it does not loop on the old one.
    document.edit([{ from: 0, to: 0, insert: "broken " }]);
    yield* step;
    yield* answer;
    yield* pause;
    expect(isBusy()).toBe(false);
    // Fixing the text gives a new map, which clears the failure and fetches enums after the pause.
    document.edit([{ from: 0, to: "broken ".length, insert: "// ok\n" }]);
    yield* step;
    yield* answer;
    yield* pause;
    expect(isBusy()).toBe(true);
    yield* answer;
    expect(compiler.compiled().enums?.choices).toEqual(["a_e"]);
  });
  return Effect.runPromise(Effect.scoped(run));
});

test("isOf does not match a field with the same name in another register on a newer map", () => {
  const two = `enum a_e { x = 0; };
addrmap top {
  reg { field { encode = a_e; } F[4]; } A;
  enum b_e { y = 0; };
  reg { field {} F[4]; } B;
};
`;
  const run = Effect.gen(function* () {
    const document = yield* documentOf(two);
    const compiler = yield* startCompiler(
      document,
      () => undefined,
      () => ({ about: "enums", places: [0] }),
    );
    yield* step;
    yield* answer;
    compiler.ask();
    yield* step;
    yield* answer;
    const before = compiler.compiled().enums;
    expect(before?.choices).toEqual(["a_e"]);
    // Produce a new map (sheet2 !== sheet1) before asking for B.F.
    document.edit([{ from: 0, to: 0, insert: "// edited\n" }]);
    yield* step;
    yield* answer;
    const { sheet } = compiler.compiled();
    expect(sheet).toBeDefined();
    if (!sheet) return;
    expect(before?.isOf(sheet, { node: 0, field: 0 })).toBe(true);
    expect(before?.isOf(sheet, { node: 1, field: 0 })).toBe(false);
  });
  return Effect.runPromise(Effect.scoped(run));
});
