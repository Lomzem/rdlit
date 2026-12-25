import { afterAll, beforeAll, expect, test } from "bun:test";
import { Effect } from "effect";
import { startBoxes } from "../support/boxes.ts";
import { documentOf } from "../support/document.ts";
import { HeldWorker } from "../support/held-worker.ts";

beforeAll(() => HeldWorker.install());
afterAll(() => HeldWorker.remove());

const FIELD = "field { sw = rw; hw = r; }";
const LOW = `${FIELD} low[7:0] = 1;`;
const TEXT = `addrmap top {\n  reg { ${LOW} } A;\n};\n`;

const pause = Effect.promise(() => Bun.sleep(0));
const answer = Effect.andThen(
  Effect.promise(async () => HeldWorker.current?.answer()),
  pause,
);

const HIGH = `${FIELD} high[15:8] = 2;`;
const TWO = TEXT.replace(LOW, `${LOW} ${HIGH}`);

test("a refused value does not go to the field that takes the row of its own one", async () => {
  const run = Effect.gen(function* () {
    const document = yield* documentOf(TWO);
    const { editing, select, said } = yield* startBoxes(document);
    yield* pause;
    yield* answer;
    select("A", "high");
    editing.type({ field: 0, key: "reset" }, "119");
    editing.commit();
    const from = TWO.indexOf(HIGH);
    document.edit([{ from, to: from + HIGH.length, insert: "" }]);
    yield* pause;
    yield* answer;
    yield* answer;
    expect(editing.box).toBeUndefined();
    expect(said).toEqual(["Source changed"]);
    expect(editing.register?.fields.map(({ name, reset }) => [name, reset])).toEqual([["low", 1n]]);
  });
  await Effect.runPromise(Effect.scoped(run));
});

test("the decoded value stays with its register when another one comes before it", async () => {
  const run = Effect.gen(function* () {
    const document = yield* documentOf(TEXT);
    const { editing, select, shown } = yield* startBoxes(document);
    yield* pause;
    yield* answer;
    select("A", "");
    editing.decode(0x55n);
    const from = TEXT.indexOf("  reg");
    document.edit([{ from, to: from, insert: `  reg { ${LOW} } FIRST;\n` }]);
    yield* pause;
    yield* answer;
    expect(shown.selected?.node).toBe(1);
    expect(editing.word).toBe(0x55n);
  });
  await Effect.runPromise(Effect.scoped(run));
});

test("a draft stays with its field when the source puts another one before it", async () => {
  const run = Effect.gen(function* () {
    const document = yield* documentOf(TEXT);
    const { editing, select } = yield* startBoxes(document);
    yield* pause;
    yield* answer;
    select("A", "low");
    editing.type({ field: 0, key: "reset" }, "5");
    const from = TEXT.indexOf(LOW);
    document.edit([{ from, to: from, insert: `${FIELD} high[15:8] = 2; ` }]);
    yield* pause;
    yield* answer;
    expect(editing.textIn({ field: 0, key: "reset" })).toBeUndefined();
    expect(editing.textIn({ field: 1, key: "reset" })).toBe("5");
    editing.commit();
    yield* pause;
    yield* answer;
    expect(document.text()).toContain("low[7:0] = 5;");
    expect(document.text()).toContain("high[15:8] = 2;");
  });
  await Effect.runPromise(Effect.scoped(run));
});
