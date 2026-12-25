import { afterAll, beforeAll, expect, test } from "bun:test";
import { Effect } from "effect";
import { addressText } from "#features/edit";
import { startBoxes } from "../support/boxes.ts";
import { documentOf } from "../support/document.ts";
import { HeldWorker } from "../support/held-worker.ts";

beforeAll(() => HeldWorker.install());
afterAll(() => HeldWorker.remove());

const USES = 3000;
/** The page needs many slices for the last use, because all others before it move too. */
const uses = Array.from({ length: USES }, (_, index) => `  pair_t G${index};`);
const TEXT = `reg r_t { field { sw = rw; } F[8]; };
regfile pair_t { r_t A; r_t B; };
addrmap top {
${uses.join("\n")}
};
`;
const LAST = USES - 1;
const ADDRESS = { field: -1, key: "address" } as const;
/** The address of the last B with this offset in each use. The uses are 16 bytes apart then. */
const lastWith = (offset: 8 | 12) => addressText(BigInt(LAST * 16 + offset));

type Boxes = Effect.Success<ReturnType<typeof startBoxes>>;

const pause = Effect.promise(() => Bun.sleep(0));
const answer = Effect.andThen(
  Effect.promise(async () => HeldWorker.current?.answer()),
  pause,
);
const wait = <T>(promise: Promise<T>) => Effect.promise(() => promise);
const isBusy = () => HeldWorker.current?.isBusy === true;
const until = (isThere: () => boolean) =>
  Effect.promise(async () => {
    while (!isThere()) await Bun.sleep(1);
  });

/** The Worker gets the edit once its meaning is there. */
const send = Effect.andThen(until(isBusy), answer);

function withLast(use: (boxes: Boxes) => Effect.Effect<void>) {
  const run = Effect.gen(function* () {
    const boxes = yield* startBoxes(yield* documentOf(TEXT));
    yield* pause;
    yield* answer;
    boxes.select(`G${LAST}.B`, "");
    yield* use(boxes);
  });
  return Effect.runPromise(Effect.scoped(run));
}

test("the typed text shows at once, and what it means follows for the newest one", () =>
  withLast(({ editing }) =>
    Effect.gen(function* () {
      editing.type(ADDRESS, lastWith(12));
      expect(editing.addressNote).toBeUndefined();
      editing.type(ADDRESS, lastWith(8));
      expect(editing.textIn(ADDRESS)).toBe(lastWith(8));
      expect(editing.addressNote).toBeUndefined();
      expect(editing.hasTyped).toBe(true);
      const hasNote = () => editing.addressNote !== undefined;
      yield* until(hasNote);
      expect(editing.addressNote).toBe(lastWith(8));
    }),
  ));

test("Enter does not wait, and the text gets the address later", () =>
  withLast(({ editing, document, shown }) =>
    Effect.gen(function* () {
      editing.type(ADDRESS, lastWith(8));
      expect(editing.commit()).toBe(true);
      expect(editing.box).toBeUndefined();
      expect(addressText(editing.register?.address ?? 0n)).toBe(lastWith(8));
      yield* send;
      expect(document.text()).toContain("r_t B @ 0x8;");
      expect(addressText(shown.sheet?.address(shown.selected?.node ?? 0) ?? 0n)).toBe(lastWith(8));
      document.undo();
      expect(document.text()).toBe(TEXT);
    }),
  ));

test("undo takes back an address whose meaning is not there yet", () =>
  withLast(({ editing, document }) =>
    Effect.gen(function* () {
      editing.type(ADDRESS, lastWith(8));
      editing.commit();
      expect(editing.undo()).toBe(true);
      expect(editing.hasTyped).toBe(false);
      expect(yield* wait(editing.settleDraft())).toBe(true);
      expect(document.text()).toBe(TEXT);
    }),
  ));

test("a save waits for the address, and fails if it is not possible", () =>
  withLast(({ editing, document }) =>
    Effect.gen(function* () {
      const wrong = addressText(BigInt(LAST * 16 + 4));
      editing.type(ADDRESS, wrong);
      expect(yield* wait(editing.settleDraft())).toBe(false);
      expect(editing.textIn(ADDRESS)).toBe(wrong);
      expect(editing.error).toMatch(/^Next 0x/u);

      editing.type(ADDRESS, lastWith(8));
      const settled = editing.settleDraft();
      yield* send;
      expect(yield* wait(settled)).toBe(true);
      expect(document.text()).toContain("r_t B @ 0x8;");
    }),
  ));

test("an address counts for the map that is there when its meaning comes", () =>
  withLast(({ editing, document }) =>
    Effect.gen(function* () {
      editing.type(ADDRESS, lastWith(8));
      editing.commit();
      const from = TEXT.indexOf("r_t A;");
      document.edit([{ from, to: from + 5, insert: "r_t A @ 0" }]);
      yield* pause;
      yield* answer;
      yield* send;
      expect(document.text()).toContain("r_t A @ 0; r_t B @ 0x8;");
    }),
  ));

test("Enter in the strip waits for a new register and for a move", () =>
  withLast(({ arranging, document }) =>
    Effect.gen(function* () {
      arranging.askRegister();
      arranging.answer({ name: "NEW" });
      const added = arranging.addRegister();
      yield* send;
      yield* wait(added);
      expect(document.text()).toContain("} NEW @ 0x8; };");
      document.undo();
      yield* pause;
      yield* answer;

      arranging.askAddress();
      arranging.answer({ address: lastWith(8) });
      const moved = arranging.move();
      yield* send;
      yield* wait(moved);
      expect(document.text()).toContain("r_t B @ 0x8;");
    }),
  ));
