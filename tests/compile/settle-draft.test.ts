import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Effect } from "effect";
import { startBoxes } from "../support/boxes.ts";
import { documentOf } from "../support/document.ts";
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

const pause = Effect.promise(() => Bun.sleep(0));
const answer = Effect.andThen(
  Effect.promise(async () => HeldWorker.current?.answer()),
  pause,
);

/** Settles the draft after the user did something, and runs `meanwhile`. */
function settleAfter(act: (boxes: Boxes) => void, meanwhile: Effect.Effect<void>) {
  const run = Effect.gen(function* () {
    const boxes = yield* startBoxes(yield* documentOf(TEXT));
    yield* pause;
    yield* answer;
    boxes.select("A", "high");
    act(boxes);
    let isSettled: boolean | undefined;
    const settled = boxes.editing.settleDraft().then((is) => (isSettled = is));
    yield* pause;
    const isAtOnce = isSettled !== undefined;
    yield* meanwhile;
    yield* Effect.promise(() => settled);
    const { document, editing } = boxes;
    return {
      isAtOnce,
      isSettled,
      resets: [...document.text().matchAll(/\] = (\w+);/gu)].map(([, reset]) => reset),
      low: editing.textIn(LOW),
    };
  });
  return Effect.runPromise(Effect.scoped(run));
}

describe("a save gets the text with each value that the user gave", () => {
  test("it goes on at once if there is none", async () => {
    expect(await settleAfter(() => undefined, Effect.void)).toEqual({
      isAtOnce: true,
      isSettled: true,
      resets: ["1", "2"],
      low: undefined,
    });
  });

  test("it waits for a draft and for a value that was sent before", async () => {
    const result = await settleAfter(
      ({ editing }) => {
        editing.set(HIGH, "7");
        editing.type(LOW, "5");
      },
      Effect.andThen(answer, answer),
    );
    expect(result).toEqual({
      isAtOnce: false,
      isSettled: true,
      resets: ["5", "7"],
      low: undefined,
    });
  });

  test("it fails if a draft is not a value, which stays in its box", async () => {
    const result = await settleAfter(({ editing }) => editing.type(LOW, "0x"), Effect.void);
    expect(result).toEqual({ isAtOnce: true, isSettled: false, resets: ["1", "2"], low: "0x" });
  });

  test("it fails if the compiler stops, and the value comes back", async () => {
    const crash = Effect.andThen(
      Effect.sync(() => HeldWorker.current?.crash()),
      pause,
    );
    const result = await settleAfter(
      ({ editing }) => editing.type(LOW, "5"),
      Effect.repeat(crash, { times: 2 }),
    );
    expect(result).toEqual({
      isAtOnce: false,
      isSettled: false,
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
    const drop = Effect.sync(() => void boxes?.compiler.dropLast());
    expect(await settleAfter(act, drop)).toEqual({
      isAtOnce: false,
      isSettled: true,
      resets: ["1", "2"],
      low: undefined,
    });
  });
});
