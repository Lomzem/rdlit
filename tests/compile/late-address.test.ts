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
      // In the first map, no offset gives this address.
      editing.type(ADDRESS, addressText(BigInt(LAST * 16 + 0x18)));
      editing.commit();
      const from = TEXT.indexOf("pair_t G0;") + "pair_t G0".length;
      document.edit([{ from, to: from, insert: " @ 0x10" }]);
      yield* pause;
      yield* answer;
      yield* send;
      expect(document.text()).toContain("r_t B @ 0x8;");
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

/** An address in G0 makes `g_t` longer, and moves H1 away. */
const TWO = `reg r_t { field { sw = rw; } F[8]; };
regfile g_t { r_t A; r_t B; };
regfile h_t { r_t A; r_t C; };
addrmap top { addressing = compact; g_t G0; g_t G1; h_t H1; };
`;

/** Gives G0.B an address, and goes on before the Worker answers. */
function behindAnother(use: (boxes: Boxes) => Effect.Effect<void>, text = TWO) {
  const run = Effect.gen(function* () {
    const boxes = yield* startBoxes(yield* documentOf(text));
    yield* pause;
    yield* answer;
    boxes.select("G0.B", "");
    boxes.editing.type(ADDRESS, "0xc");
    boxes.editing.commit();
    boxes.select("H1.C", "");
    yield* use(boxes);
  });
  return Effect.runPromise(Effect.scoped(run));
}

function addressOf({ shown: { sheet } }: Boxes, path: string) {
  return sheet && addressText(sheet.address(sheet.nodeAt(path)));
}

test("a second address goes where the user typed it, also before the first one is there", () =>
  behindAnother((boxes) =>
    Effect.gen(function* () {
      boxes.editing.type(ADDRESS, "0x28");
      boxes.editing.commit();
      const settled = boxes.editing.settleDraft();
      yield* answer;
      yield* send;
      expect(yield* wait(settled)).toBe(true);
      expect(addressOf(boxes, "G0.B")).toBe("0x0000_000C");
      expect(addressOf(boxes, "H1.C")).toBe("0x0000_0028");
    }),
  ));

test("a removed address gives the place in the new map, also before the first one is there", () =>
  behindAnother(
    (boxes) =>
      Effect.gen(function* () {
        const { editing, document } = boxes;
        editing.type(ADDRESS, "");
        // Without the first edit.
        expect(editing.addressNote).toBe("0x0000_0014");
        editing.commit();
        const settled = editing.settleDraft();
        yield* answer;
        yield* send;
        expect(yield* wait(settled)).toBe(true);
        expect(document.text()).toContain("h_t { r_t A; r_t C; }");
        expect(addressOf(boxes, "H1.C")).toBe("0x0000_0024");
      }),
    TWO.replace("r_t C;", "r_t C @ 0x8;"),
  ));

test("a move and a new register cannot go to another address than the typed one", () =>
  behindAnother((boxes) =>
    Effect.gen(function* () {
      const { arranging, document } = boxes;
      arranging.askAddress();
      arranging.answer({ address: "0x28" });
      yield* wait(arranging.move());
      yield* answer;
      yield* send;
      expect(arranging.error).toBe("Moves C to 0x0000_0038");
      expect(document.text()).toContain("h_t { r_t A; r_t C; }");
      arranging.cancel();

      document.undo();
      yield* pause;
      yield* answer;
      expect(document.text()).toBe(TWO);
      boxes.select("G0.B", "");
      boxes.editing.type(ADDRESS, "0xc");
      boxes.editing.commit();
      boxes.select("H1.C", "");
      arranging.askRegister();
      arranging.answer({ name: "NEW", address: "0x28" });
      yield* wait(arranging.addRegister());
      yield* answer;
      yield* send;
      expect(arranging.error).toBe("Moves NEW to 0x0000_0038");
      expect(document.text()).not.toContain("NEW");
    }),
  ));
