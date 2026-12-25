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
