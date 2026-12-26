import { expect, test } from "bun:test";
import { Effect } from "effect";
import { array, asyncProperty, assert, integer, nat, tuple, uniqueArray } from "fast-check";
import { textOf as wordsOf, type Sheet } from "#features/compile";
import { addressText } from "#features/edit";
import { finish } from "#lib/steps.ts";
import { nodeNamed, nodesOf, sheetOf, startSheets } from "../../../tests/support/sheet.ts";
import { edited, movedBetween } from "../../../tests/support/edited.ts";
import {
  destinationsOf,
  firstAddress,
  firstOf,
  freeOffset,
  parseRegister,
  planDeletion,
  planMove,
} from "./plan.ts";

const REG = "reg { field { sw = rw; hw = r; } value[8] = 0x5; }";

/** A register at each of these words. */
function textOf(words: readonly number[]) {
  return `addrmap top {\n${words.map((word) => `${REG} R${word} @ ${word * 4};`).join("\n")}\n};`;
}

/** Moves some registers by a distance. */
function movedBy(sheet: Sheet, nodes: readonly number[], distance: bigint) {
  const address = sheet.address(firstOf(sheet, nodes)) + distance;
  return finish(planMove(sheet, nodes, { address, elementOf: () => 0 }));
}

const words = uniqueArray(nat(24), { minLength: 1, maxLength: 12 });

const moves = array(tuple(nat(), integer({ min: -24, max: 24 })), { minLength: 20, maxLength: 20 });

function checkMove(sheet: Sheet, mask: number, shift: number) {
  const nodes = nodesOf(sheet);
  const chosen = nodes.filter((node) => node === mask % nodes.length || (mask >> node) % 2 === 1);
  const distance = BigInt(shift * 4);
  const plan = movedBy(sheet, chosen, distance);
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
    const to = sheet.address(node) + distance;
    return chosen.includes(nodes.find((other) => sheet.address(other) === to) ?? node);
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
    `addrmap top { ${REG} A @ 0x0; ${REG} B[4] @ 0x10; regfile { ${REG} C; } F @ 0x100;
      regfile { ${REG} D @ 0x8; } G @ 0x200; };`,
  );
  expect(movedBy(sheet, [nodeNamed(sheet, "A")], 0x14n)).toBe("In use by B");
  expect(movedBy(sheet, [nodeNamed(sheet, "A")], 0x2n)).toBe("Align to 4 bytes");
  expect(movedBy(sheet, [nodeNamed(sheet, "C")], -4n)).toBe("Next 0x0000_0104");
  expect(movedBy(sheet, [nodeNamed(sheet, "D")], -12n)).toBe("Min 0x0000_0200");
  expect(freeOffset(sheet, nodeNamed(sheet, "A"))).toBe(4n);
  expect(freeOffset(sheet, nodeNamed(sheet, "B"))).toBe(0x20n);
});

test("a new register stays clear of the bytes after the last element of an array", async () => {
  const sheet = await sheetOf(`addrmap top {
    reg { field { sw = rw; } a[8]; } A[2] @ 0x0 += 0x10;
    reg { field { sw = rw; } a[8]; } B @ 0x40;
  };`);
  expect(freeOffset(sheet, nodeNamed(sheet, "A"))).toBe(0x20n);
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
  expect(movedBy(sheet, [load], 4n)).toMatchObject({ count: 0 });
  expect(destinationsOf(sheet, [])).toMatchObject([{ path: "Timer", from: 0n, to: 0xebn }]);
});

/** Adds a register at the address that the page suggests, and gives the rest with it. */
async function addBehind(text: string, path: string) {
  let announced = "";
  const result = await edited(text, (sheet, declared) => {
    const node = sheet.nodeAt(path);
    const first = firstAddress(sheet, node, () => 0);
    const address = typeof first === "string" ? first : addressText(first);
    const added = finish(parseRegister(sheet, node, { name: "NEW", address, elementOf: () => 0 }));
    if ("wrong" in added) {
      expect(added.error).toBe("");
      return [];
    }
    const { offset, also } = added;
    const { label, told } = also;
    announced = wordsOf(label);
    const place = declared({ node, field: -1 });
    return [{ kind: "addRegister", at: place, name: "NEW", offset, also: told }];
  });
  const moved = result.after ? movedBetween(result.before, result.after) : [];
  return { ...result, announced, moved };
}

test.each<[string, string, string, readonly string[]]>([
  ["no addresses", `  ${REG} A;\n  ${REG} B;\n  ${REG} C;\n`, "NEW @ 0xC;\n};", []],
  ["a gap", `  ${REG} A @ 0x0;\n  ${REG} B @ 0x10;\n`, "NEW @ 0x4;\n  reg {", []],
  ["a list of registers", `  ${REG} A, B, C;\n`, "NEW @ 0xC;\n};", []],
  ["a container that grows", `  regfile { ${REG} A; } P;\n  ${REG} Q;\n`, "NEW @ 0x4;", ["Q"]],
])("a new register behind one in %s moves only what the page tells", async (...given) => {
  const [, body, written, names] = given;
  const text = `addrmap top {\n${body}};\n`.replaceAll("\n", "\r\n");
  const result = await addBehind(text, body.includes("regfile") ? "P.A" : "A");
  expect(result.refusal).toBe("");
  expect(result.text.replaceAll("\r\n", "\n")).toContain(written);
  expect(result.text).not.toMatch(/(?<!\r)\n/u);
  expect(result).toMatchObject({
    undone: text,
    announced: names.map((name) => `+ ${name}`).join(),
    moved: names,
  });
});

test("a deletion tells what moves into the place", async () => {
  const text = `addrmap top {\n  ${REG} A;\n  ${REG} B;\n  ${REG} C @ 0x10;\n};\n`;
  const result = await edited(text, (sheet, declared) => {
    const plan = planDeletion(sheet, [sheet.nodeAt("A")]);
    if (typeof plan === "string" || "last" in plan) return [];
    expect(wordsOf(plan.also.label)).toBe("+ B");
    const place = declared({ node: plan.nodes[0] ?? -1, field: -1 });
    return [{ kind: "delete", at: place, also: plan.also.told }];
  });
  expect(result).toMatchObject({ refusal: "", undone: text });
  expect(result.text).toBe(text.replace(`  ${REG} A;\n`, ""));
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

const TYPES = `regfile g_t #(longint unsigned S = 0x10) {
  ${REG} A; ${REG} B; ${REG} C @ S; ${REG} D;
};`;

test.each([
  `${TYPES} addrmap top { g_t G[4]; g_t #(.S(0x20)) H; ${REG} Z; };`,
  `${TYPES} addrmap top { regfile { g_t #(.S(0x2C)) G; ${REG} E; } K[3]; g_t H; };`,
])("an address that the page offers is free for a new register and a move: %#", async (text) => {
  const sheet = await sheetOf(text);
  const elementOf = (container: number) => Math.min(1, sheet.count(container) - 1);
  const add = (node: number, address: string) => {
    const read = finish(parseRegister(sheet, node, { name: "NEW", address, elementOf }));
    return "wrong" in read ? read.error : undefined;
  };
  const move = (node: number, address: string) => {
    const plan = finish(
      planMove(sheet, [node], { address: BigInt(address.replaceAll("_", "")), elementOf }),
    );
    return typeof plan === "string" ? plan : undefined;
  };
  const addresses = Array.from({ length: 64 }, (_, word) => `0x${(word * 4).toString(16)}`);
  const registers = nodesOf(sheet).filter((node) => sheet.isRegister(node));
  for (const plan of [add, move]) {
    const offers = registers.flatMap((node) =>
      addresses.flatMap((address) => {
        const offer = /^(?:Next|Min) (.*)$/u.exec(plan(node, address) ?? "")?.[1];
        return offer === undefined ? [] : [{ node, offer }];
      }),
    );
    expect(offers.length).toBeGreaterThan(10);
    for (const { node, offer } of offers) expect(plan(node, offer)).toBeUndefined();
  }
});
