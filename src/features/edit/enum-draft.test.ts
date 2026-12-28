import { afterAll, beforeAll, expect, test } from "bun:test";
import { Effect } from "effect";
import { startBoxes } from "../../../tests/support/boxes.ts";
import { documentOf } from "../../../tests/support/document.ts";
import { HeldWorker } from "../../../tests/support/held-worker.ts";
import { enumTrial, nextValue } from "./enum-draft.ts";

beforeAll(() => HeldWorker.install());
afterAll(() => HeldWorker.remove());

const step = Effect.promise(() => Bun.sleep(0));
const answer = Effect.andThen(
  Effect.promise(async () => HeldWorker.current?.answer()),
  step,
);

function rows(...values: readonly string[]) {
  return values.map((value) => ({ name: "", value }));
}

test("the next value follows the largest one, and fills a gap if the field has no more", () => {
  expect(nextValue(rows("0x0", "4"), 7n)).toBe(5n);
  expect(nextValue(rows("0x0", "0x7", "?"), 7n)).toBe(1n);
  expect(nextValue(rows("0", "1"), 1n)).toBeUndefined();
  expect(nextValue(rows("0xFFFFFFFFFFFFFFFF"), (1n << 64n) - 1n)).toBe(0n);
});

test.each(["rw", "woclr", "regalign", "wr"])("a value cannot have the name %s", (name) => {
  const draft = { name: "mode_e", rows: [{ name, value: "0" }] };
  const trial = enumTrial(draft, { used: [], most: 1n });
  expect(trial).toMatchObject({ wrong: { row: 0, key: "name", error: "Reserved word" } });
});

test("commit reads the paths of the told fields from the map that the enum facts came from", async () => {
  const text = `enum mode_e { off = 0; on = 1; };
addrmap top {
  reg { field { sw = rw; hw = r; } F[2] = 0; } A @ 0x0;
  reg { field { encode = mode_e; } F[2] = mode_e::on; } B @ 0x4;
};
`;
  const run = Effect.gen(function* () {
    const document = yield* documentOf(text);
    const { compiler, editing, said, select } = yield* startBoxes(document, {
      enumsFor: (selected) => selected,
    });
    yield* step;
    yield* answer;
    select("B", "F");
    compiler.ask();
    yield* step;
    yield* answer;
    editing.enumeration.show(0, false);
    // Insert a register before A so every node index shifts in the next map before new enums arrive.
    const at = text.indexOf("  reg {");
    document.edit([
      {
        from: at,
        to: at,
        insert: "  reg { field { sw = rw; hw = r; } F[2] = 0; } FIRST @ 0x10;\n",
      },
    ]);
    yield* step;
    yield* answer;
    editing.enumeration.type({ row: 1, key: "value" }, "2");
    expect(editing.enumeration.commit()).toBe(true);
    yield* step;
    yield* answer;
    expect(said).toEqual([]);
    expect(document.text()).toContain("on = 2;");
  });
  await Effect.runPromise(Effect.scoped(run));
});
