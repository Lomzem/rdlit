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
      () => ({ node: 0, field: 0 }),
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
      compiler.readEnums();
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
        if (sheet && !enums) compiler?.readEnums();
      },
      () => ({ node: 0, field: 0 }),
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
      compiler.readEnums();
      yield* step;
      HeldWorker.current?.crash();
      yield* step;
      yield* answer;
      yield* pause;
      expect(isBusy()).toBe(false);
      expect(compiler.compiled()).toMatchObject({ progress: "ready", enums: undefined });
      compiler.readEnums();
      yield* step;
      yield* answer;
      expect(compiler.compiled().enums?.uses).toEqual([{ node: 0, field: 0 }]);
    }),
  ));
