import { afterAll, beforeAll, expect, test } from "bun:test";
import { Effect } from "effect";
import { startBoxes } from "../../../tests/support/boxes.ts";
import { documentOf } from "../../../tests/support/document.ts";
import { HeldWorker } from "../../../tests/support/held-worker.ts";

beforeAll(() => HeldWorker.install());
afterAll(() => HeldWorker.remove());

const FIELD = "field { sw = rw; hw = r; }";
const pause = Effect.promise(() => Bun.sleep(0));
const answer = Effect.andThen(
  Effect.promise(async () => HeldWorker.current?.answer()),
  pause,
);

test.each([
  ["", `${FIELD} A[1:0];`, "FIELD_2[2:2]"],
  // Bit 31 is the lowest one there.
  ["msb0; ", `${FIELD} A[30:31];`, "FIELD_29[29:29]"],
])(
  "a new field takes the lowest free bit with the numbers of its register, %s",
  async (order, field, made) => {
    const run = Effect.gen(function* () {
      const document = yield* documentOf(`addrmap top { ${order}reg { ${field} } R; };`);
      const { arranging, select } = yield* startBoxes(document);
      yield* pause;
      yield* answer;
      select("R", "A");
      arranging.addField();
      yield* pause;
      yield* answer;
      expect(document.text()).toContain(made);
    });
    await Effect.runPromise(Effect.scoped(run));
  },
);

const LINES = `reg queue_t { ${FIELD} A[8] = 0; ${FIELD} B[8] = 0; };
addrmap top {
  queue_t Q0 @ 0x0;
  queue_t Q1 @ 0x4;
  queue_t Q2 @ 0x8;
  Q1.A->reset = 7;
  Q1.B->reset = 7;
};
`;

type Boxes = Effect.Success<ReturnType<typeof startBoxes>>;

function withLines(use: (boxes: Boxes) => Effect.Effect<void>) {
  const run = Effect.gen(function* () {
    const boxes = yield* startBoxes(yield* documentOf(LINES));
    yield* pause;
    yield* answer;
    yield* use(boxes);
  });
  return Effect.runPromise(Effect.scoped(run));
}

test("a yes before the answer deletes a register if nothing else goes with it", () =>
  withLines(({ document, compiler, arranging, select }) =>
    Effect.gen(function* () {
      select("Q2", "A");
      arranging.askDelete();
      arranging.delete();
      yield* pause;
      expect(compiler.compiled().hasPending).toBe(false);
      expect(arranging.isBusy).toBe(true);
      yield* answer;
      expect(compiler.compiled().hasPending).toBe(true);
      yield* answer;
      expect(document.text()).toBe(LINES.replace("  queue_t Q2 @ 0x8;\n", ""));
    }),
  ));

test("undo takes back a deletion that waits for its assignments, and no older step", () =>
  withLines(({ document, arranging, select, undo }) =>
    Effect.gen(function* () {
      const prior = LINES.replace("reset = 7;", "reset = 8;");
      document.edit([{ from: LINES.indexOf("7;"), to: LINES.indexOf("7;") + 1, insert: "8" }]);
      yield* pause;
      yield* answer;
      select("Q2", "A");
      arranging.askDelete();
      arranging.delete();
      yield* pause;
      undo();
      yield* pause;
      yield* answer;
      expect(document.text()).toBe(prior);
      expect(arranging.isBusy).toBe(false);
    }),
  ));

test("a yes before the answer waits for a second one if assignments go too", () =>
  withLines(({ document, arranging, select }) =>
    Effect.gen(function* () {
      select("Q1", "A");
      arranging.askDelete();
      arranging.delete();
      yield* pause;
      yield* answer;
      yield* answer;
      expect(document.text()).toBe(LINES);
      expect(arranging.losses).toEqual(["2 assignments"]);
      arranging.delete();
      yield* pause;
      yield* answer;
      expect(document.text()).not.toContain("Q1");
    }),
  ));

test("without an answer the page tells of no assignments, and none goes away", () =>
  withLines(({ document, arranging, select }) =>
    Effect.gen(function* () {
      select("Q1", "A");
      arranging.askDelete();
      arranging.delete();
      yield* pause;
      HeldWorker.current?.crash();
      yield* pause;
      yield* answer;
      yield* answer;
      expect(document.text()).toBe(LINES);
      expect(arranging.prompt).toMatchObject({ kind: "said", isWrong: true });
    }),
  ));

test("a field that goes away tells how many assignments went with it", () =>
  withLines(({ document, arranging, select }) =>
    Effect.gen(function* () {
      select("Q1", "B");
      arranging.removeField(0);
      yield* pause;
      yield* answer;
      expect(document.text()).not.toContain("Q1.B");
      expect(arranging.prompt).toMatchObject({ text: "Removed B · 1 assignment" });
    }),
  ));

test("picking or toggling another register during a pending eager delete clears isBusy", () =>
  withLines(({ document, arranging, select }) =>
    Effect.gen(function* () {
      select("Q0", "A");
      arranging.askDelete();
      arranging.delete();
      yield* pause;
      expect(arranging.isBusy).toBe(true);
      arranging.toggle(2);
      expect(arranging.isBusy).toBe(false);
      expect(arranging.prompt).toBeUndefined();
      yield* answer;
      // Subsequent edits still work instead of being blocked by stale isBusy.
      select("Q2", "A");
      arranging.addField();
      yield* pause;
      yield* answer;
      expect(document.text()).toContain("FIELD_16[16:16]");
    }),
  ));

test("a source edit leaving the chosen register as the last one clears a pending eager delete", () =>
  withLines(({ document, arranging, select }) =>
    Effect.gen(function* () {
      select("Q2", "A");
      arranging.askDelete();
      arranging.delete();
      yield* pause;
      expect(arranging.isBusy).toBe(true);
      const onlyQ2 = `reg queue_t { ${FIELD} A[8] = 0; ${FIELD} B[8] = 0; };\naddrmap top {\n  queue_t Q2 @ 0x8;\n};\n`;
      document.edit([{ from: 0, to: document.length(), insert: onlyQ2 }]);
      yield* pause;
      yield* answer;
      yield* answer;
      expect(arranging.isBusy).toBe(false);
      expect(arranging.prompt).toBeUndefined();
      expect(document.text()).toBe(onlyQ2);
    }),
  ));

test("a source edit removing the chosen register clears a pending eager delete", () =>
  withLines(({ document, arranging, select }) =>
    Effect.gen(function* () {
      select("Q2", "A");
      arranging.askDelete();
      arranging.delete();
      yield* pause;
      const withoutQ2 = LINES.replace("  queue_t Q2 @ 0x8;\n", "");
      document.edit([{ from: 0, to: document.length(), insert: withoutQ2 }]);
      yield* pause;
      yield* answer;
      yield* answer;
      expect(arranging.isBusy).toBe(false);
      expect(arranging.prompt).toBeUndefined();
      expect(arranging.chosen).toEqual([]);
    }),
  ));

test("a Worker crash on in-flight enums does not deadlock a pending eager delete", async () => {
  const withEnum = `enum mode_e { off = 0; on = 1; };\n${LINES.replace("A[8] = 0;", "A[8] = 0; field { encode = mode_e; } M[2];")}`;
  const run = Effect.gen(function* () {
    const document = yield* documentOf(withEnum);
    const { compiler, arranging, select } = yield* startBoxes(document, {
      enumsFor: (selected) => selected,
    });
    yield* pause;
    yield* answer;
    select("Q0", "M");
    compiler.ask();
    yield* pause;
    // enums for Q0.M are now in flight; start an eager delete on Q2 before they return.
    select("Q2", "M");
    arranging.askDelete();
    arranging.delete();
    yield* pause;
    HeldWorker.current?.crash();
    yield* pause;
    // Restarted Worker compiles the map, answers Q2's assignments, then deletes Q2.
    yield* answer;
    yield* answer;
    yield* answer;
    expect(arranging.isBusy).toBe(false);
    expect(document.text()).not.toContain("Q2");
  });
  await Effect.runPromise(Effect.scoped(run));
});

test("a Worker crash on cancelled Q0 assignments does not deadlock a pending eager delete on Q2", () =>
  withLines(({ document, arranging, select }) =>
    Effect.gen(function* () {
      select("Q0", "A");
      arranging.askDelete();
      yield* pause;
      // Q0's assignments are in flight; cancel and start an eager delete on Q2.
      arranging.cancel();
      select("Q2", "A");
      arranging.askDelete();
      arranging.delete();
      yield* pause;
      HeldWorker.current?.crash();
      yield* pause;
      yield* answer;
      yield* answer;
      yield* answer;
      expect(arranging.isBusy).toBe(false);
      expect(document.text()).not.toContain("Q2");
    }),
  ));
