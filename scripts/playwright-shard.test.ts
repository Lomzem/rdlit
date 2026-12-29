import { expect, test } from "bun:test";
import InterleavedShard from "./playwright-shard.ts";

type Mode = "serial" | "parallel" | "default";

interface FakeTest {
  readonly type: "test";
  readonly id: string;
}

interface FakeSuite {
  readonly type: "root" | "project" | "file" | "describe";
  readonly mode: Mode;
  readonly items: readonly (FakeTest | FakeSuite)[];
  entries(): readonly (FakeTest | FakeSuite)[];
  allTests(): readonly FakeTest[];
}

function fakeTest(id: string): FakeTest {
  return { type: "test", id };
}

function fakeSuite(
  type: FakeSuite["type"],
  items: readonly (FakeTest | FakeSuite)[],
  mode: Mode = "parallel",
): FakeSuite {
  return {
    type,
    mode,
    items,
    entries: () => items,
    allTests: () => items.flatMap((item) => (item.type === "test" ? [item] : item.allTests())),
  };
}

async function runShard(root: FakeSuite, shard: { current: number; total: number } | null) {
  const excluded = new Set<FakeTest>();
  let skippedBuiltIn = false;
  await new InterleavedShard().preprocess({
    config: { shard },
    suite: root,
    testRun: {
      mode: (suite) => suite.mode,
      skipSharding: () => {
        skippedBuiltIn = true;
      },
      exclude: (item) => {
        excluded.add(item);
      },
    },
  });
  return {
    skippedBuiltIn,
    kept: root
      .allTests()
      .filter((item) => !excluded.has(item))
      .map((item) => item.id),
  };
}

test("deals parallel tests round-robin across shards with no duplicates or omissions", async () => {
  const fileA = fakeSuite("file", ["a1", "a2", "a3", "a4"].map(fakeTest));
  const fileB = fakeSuite("file", ["b1", "b2", "b3"].map(fakeTest));
  const root = fakeSuite("root", [fakeSuite("project", [fileA, fileB])], "default");

  const shards = await Promise.all(
    [1, 2, 3].map((current) => runShard(root, { current, total: 3 })),
  );

  expect(shards.every((shard) => shard.skippedBuiltIn)).toBe(true);
  expect(shards.map((shard) => shard.kept)).toEqual([
    ["a1", "a4", "b3"],
    ["a2", "b1"],
    ["a3", "b2"],
  ]);
  const combined = shards.flatMap((shard) => shard.kept);
  expect(combined.toSorted()).toEqual(
    root
      .allTests()
      .map((item) => item.id)
      .toSorted(),
  );
});

test("keeps serial and default suites intact as single units", async () => {
  const serial = fakeSuite("describe", ["s1", "s2", "s3"].map(fakeTest), "serial");
  const fileDefault = fakeSuite("file", ["d1", "d2"].map(fakeTest), "default");
  const fileParallel = fakeSuite("file", [fakeTest("p1"), serial, fakeTest("p2")], "parallel");
  const root = fakeSuite(
    "root",
    [fakeSuite("project", [fileParallel, fileDefault], "default")],
    "default",
  );

  const shard1 = await runShard(root, { current: 1, total: 2 });
  const shard2 = await runShard(root, { current: 2, total: 2 });

  expect(shard1.kept).toEqual(["p1", "p2"]);
  expect(shard2.kept).toEqual(["s1", "s2", "s3", "d1", "d2"]);
});

test("leaves unsharded runs untouched", async () => {
  const root = fakeSuite("root", [
    fakeSuite("project", [fakeSuite("file", ["a1", "a2"].map(fakeTest))]),
  ]);

  const unsharded = await runShard(root, null);
  const single = await runShard(root, { current: 1, total: 1 });

  expect(unsharded).toEqual({ skippedBuiltIn: false, kept: ["a1", "a2"] });
  expect(single).toEqual({ skippedBuiltIn: false, kept: ["a1", "a2"] });
});
