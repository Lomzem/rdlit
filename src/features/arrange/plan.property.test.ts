import { expect, test } from "bun:test";
import { Effect } from "effect";
import { array, asyncProperty, assert, integer, nat, tuple, uniqueArray } from "fast-check";
import type { Sheet } from "#features/compile";
import { nodeNamed, nodesOf, sheetOf, startSheets } from "../../../tests/support/sheet.ts";
import { destinationsOf, freeAddress, planMove } from "./plan.ts";

const REG = "reg { field { sw = rw; hw = r; } value[8] = 0x5; }";

/** A register at each of these words. */
function textOf(words: readonly number[]) {
  return `addrmap top {\n${words.map((word) => `${REG} R${word} @ ${word * 4};`).join("\n")}\n};`;
}

const words = uniqueArray(nat(24), { minLength: 1, maxLength: 12 });

const moves = array(tuple(nat(), integer({ min: -24, max: 24 })), { minLength: 20, maxLength: 20 });

function checkMove(sheet: Sheet, mask: number, shift: number) {
  const nodes = nodesOf(sheet);
  const chosen = nodes.filter((node) => node === mask % nodes.length || (mask >> node) % 2 === 1);
  const distance = BigInt(shift * 4);
  const plan = planMove(sheet, chosen, distance);
  if (typeof plan === "string") {
    expect(chosen.some((node) => sheet.address(node) + distance < 0n)).toBe(true);
    return;
  }
  for (const node of chosen) {
    expect(plan.offsets.get(node)).toBe(sheet.address(node) + distance);
  }
  const after = nodes.map((node) => plan.offsets.get(node) ?? sheet.address(node));
  expect(new Set(after).size).toBe(nodes.length);
  const isFree = chosen.every((node) => {
    const [owner = node] = sheet.atAddress(sheet.address(node) + distance);
    return chosen.includes(owner);
  });
  expect(plan.count === 0).toBe(isFree);
  expect(plan.offsets.size).toBe(chosen.length + plan.count);
}

test("moved registers keep their distances, nothing overlaps, and only what is in the way moves", () => {
  const checkAll = Effect.gen(function* () {
    const read = yield* startSheets;
    const holds = asyncProperty(words, moves, async (all, list) => {
      const sheet = await Effect.runPromise(read(textOf(all)));
      for (const [mask, shift] of list) checkMove(sheet, mask, shift);
    });
    yield* Effect.promise(() => assert(holds, { numRuns: 100 }));
  });
  return Effect.runPromise(Effect.scoped(checkAll));
});

test("a move cannot push an array or go below its container", async () => {
  const sheet = await sheetOf(
    `addrmap top { ${REG} A @ 0x0; ${REG} B[4] @ 0x10; regfile { ${REG} C; } F @ 0x100; };`,
  );
  expect(planMove(sheet, [nodeNamed(sheet, "A")], 0x14n)).toBe("In use by B");
  expect(planMove(sheet, [nodeNamed(sheet, "A")], 0x2n)).toBe("Align to 4 bytes");
  expect(planMove(sheet, [nodeNamed(sheet, "C")], -4n)).toBe("Min 0x0000_0100");
  expect(freeAddress(sheet, nodeNamed(sheet, "A"))).toBe(4n);
  expect(freeAddress(sheet, nodeNamed(sheet, "B"))).toBe(0x20n);
});

test("a register in an array without a row takes only its own bytes", async () => {
  const group = 'doc_group = \'{"Timer"};';
  const sheet = await sheetOf(`property doc_group { type = string[]; component = reg; };
    addrmap top { regfile {
      reg { ${group} field { sw = rw; } a[8]; } LOAD @ 0x0;
      reg { ${group} field { sw = rw; } a[8]; } VALUE @ 0x8;
    } TIMER[8] @ 0x0 += 0x20; };`);
  const load = nodeNamed(sheet, "LOAD");
  expect(sheet.extent(load)).toBe(4n);
  expect(planMove(sheet, [load], 4n)).toMatchObject({ count: 0 });
  expect(destinationsOf(sheet, [])).toMatchObject([{ path: "Timer", from: 0n, to: 0xebn }]);
});

function at(folder: string, name: string, address: string) {
  return `reg { doc_group = '{"${folder}"}; field { sw = rw; } a[8]; } ${name} @ ${address};`;
}

test("a destination has the range, the first gap and some registers of its folder", async () => {
  const sheet = await sheetOf(`property doc_group { type = string[]; component = reg; };
    addrmap top {
      ${at("Timer", "T1", "0x14")} ${at("Timer", "T0", "0x10")} ${at("Timer", "T2", "0x20")}
      ${at("Clock", "C0", "0x40")} ${at("Reset", "R0", "0x50")}
    };`);
  const [t0 = -1, t1 = -1, t2 = -1, c0 = -1] = ["T0", "T1", "T2", "C0"].map((name) =>
    nodeNamed(sheet, name),
  );
  const [timer, clock] = destinationsOf(sheet, [nodeNamed(sheet, "R0")]);
  expect(timer).toEqual({
    path: "Timer",
    from: 0x10n,
    to: 0x23n,
    free: { from: 0x18n, to: 0x1fn },
    sample: [t0, t1, t2],
  });
  expect(clock).toMatchObject({ path: "Clock", free: { from: 0x44n, to: undefined } });
  const paths = (...chosen: readonly number[]) =>
    destinationsOf(sheet, chosen).map(({ path }) => path);
  expect(paths(t0, t1)).toEqual(["Clock", "Reset"]);
  expect(paths(t0, c0)).toEqual(["Timer", "Clock", "Reset"]);
});
