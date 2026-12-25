import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Effect, Fiber, Result } from "effect";
import { startBoxes } from "../support/boxes.ts";
import { HeldWorker } from "../support/held-worker.ts";

beforeAll(() => HeldWorker.install());
afterAll(() => HeldWorker.remove());

const TEXT = `addrmap top {
  reg { field { sw = rw; hw = r; } low[8] = 1; field { sw = rw; hw = r; } high[8] = 2; } A;
};
`;
/** The map has the highest bits first. */
const HIGH = { field: 0, key: "reset" } as const;
const LOW = { field: 1, key: "reset" } as const;

type Boxes = Effect.Success<ReturnType<typeof startBoxes>>;

const settle = Effect.promise(() => Bun.sleep(0));
const answer = Effect.andThen(
  Effect.promise(async () => HeldWorker.current?.answer()),
  settle,
);

/** Runs `finish` after the user did something, and `meanwhile` until it ends. */
function finishAfter(act: (boxes: Boxes) => void, meanwhile: Effect.Effect<void>) {
  const run = Effect.gen(function* () {
    const boxes = yield* startBoxes(TEXT);
    yield* settle;
    yield* answer;
    boxes.select("A", 0);
    act(boxes);
    const finish = yield* Effect.forkChild(Effect.result(boxes.editing.finish));
    yield* settle;
    const isAtOnce = finish.pollUnsafe() !== undefined;
    yield* meanwhile;
    const result = yield* Fiber.join(finish);
    const { document, editing } = boxes;
    return {
      isAtOnce,
      reason: Result.isFailure(result) ? result.failure.reason : undefined,
      resets: [...document.text().matchAll(/\] = (\w+);/gu)].map(([, reset]) => reset),
      low: editing.textIn(LOW),
    };
  });
  return Effect.runPromise(Effect.scoped(run));
}

describe("a save gets the text with each value that the user gave", () => {
  test("it goes on at once if there is none", async () => {
    expect(await finishAfter(() => undefined, Effect.void)).toEqual({
      isAtOnce: true,
      reason: undefined,
      resets: ["1", "2"],
      low: undefined,
    });
  });

  test("it waits for a draft and for a value that was sent before", async () => {
    const result = await finishAfter(
      ({ editing }) => {
        editing.set(HIGH, "7");
        editing.type(LOW, "5");
      },
      Effect.andThen(answer, answer),
    );
    expect(result).toEqual({
      isAtOnce: false,
      reason: undefined,
      resets: ["5", "7"],
      low: undefined,
    });
  });

  test("it fails if a draft is not a value, which stays in its box", async () => {
    const { reason, ...rest } = await finishAfter(
      ({ editing }) => editing.type(LOW, "0x"),
      Effect.void,
    );
    expect(reason).toBeTruthy();
    expect(rest).toEqual({ isAtOnce: true, resets: ["1", "2"], low: "0x" });
  });

  test("it fails if the compiler stops, and the value comes back", async () => {
    const crash = Effect.andThen(
      Effect.sync(() => HeldWorker.current?.crash()),
      settle,
    );
    const result = await finishAfter(
      ({ editing }) => editing.type(LOW, "5"),
      Effect.repeat(crash, { times: 2 }),
    );
    expect(result).toEqual({
      isAtOnce: false,
      reason: "Compiler stopped",
      resets: ["1", "2"],
      low: "5",
    });
  });

  test("it goes on if the user drops the value", async () => {
    let boxes: Boxes | undefined;
    const act = (started: Boxes) => {
      boxes = started;
      started.editing.type(LOW, "5");
    };
    const drop = Effect.sync(() => void boxes?.editing.dropLast());
    expect(await finishAfter(act, drop)).toEqual({
      isAtOnce: false,
      reason: undefined,
      resets: ["1", "2"],
      low: undefined,
    });
  });
});
