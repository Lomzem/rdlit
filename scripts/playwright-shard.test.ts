import type { Suite, TestRun } from "@playwright/test/reporter";
import { expect, test } from "bun:test";
import InterleavedShard from "./playwright-shard.ts";

type Mode = ReturnType<TestRun["mode"]>;

interface FakeTest {
  readonly type: "test";
  readonly id: string;
  parent?: FakeSuite;
}

interface FakeSuite {
  readonly type: Suite["type"];
  readonly mode: Mode;
  parent?: FakeSuite;
  readonly items: (FakeTest | FakeSuite)[];
  entries(): readonly (FakeTest | FakeSuite)[];
  allTests(): readonly FakeTest[];
}

function fakeTest(id: string): FakeTest {
  return { type: "test", id };
}

function fakeSuite(
  type: Suite["type"],
  items: readonly (FakeTest | FakeSuite)[],
  mode: Mode = "parallel",
): FakeSuite {
  const mutable = [...items];
  const suite: FakeSuite = {
    type,
    mode,
    items: mutable,
    entries: () => mutable,
    allTests: () => mutable.flatMap((item) => (item.type === "test" ? [item] : item.allTests())),
  };
  for (const item of mutable) item.parent = suite;
  return suite;
}

/** Mimics Playwright's Suite._detach, which mutates parent entries in place. */
function detach(target: FakeTest | FakeSuite) {
  const { parent } = target;
  if (!parent) return;
  const at = parent.items.indexOf(target);
  if (at !== -1) parent.items.splice(at, 1);
  if (parent.items.length === 0) detach(parent);
}

async function runShard(build: () => FakeSuite, shard: { current: number; total: number } | null) {
  const root = build();
  const excluded: (FakeTest | FakeSuite)[] = [];
  let skippedBuiltIn = false;
  await new InterleavedShard().preprocess({
    config: { shard },
    suite: root,
    testRun: {
      mode: (suite) => suite.mode,
      skipSharding: () => {
        skippedBuiltIn = true;
      },
      exclude: (target) => {
        excluded.push(target);
        detach(target);
      },
    },
  });
  return {
    skippedBuiltIn,
    excluded,
    kept: root.allTests().map((item) => item.id),
  };
}

function parallelRoot() {
  const fileA = fakeSuite("file", ["a1", "a2", "a3", "a4"].map(fakeTest));
  const fileB = fakeSuite("file", ["b1", "b2", "b3"].map(fakeTest));
  return fakeSuite("root", [fakeSuite("project", [fileA, fileB])], "default");
}

function mixedRoot() {
  const emptySerial = fakeSuite("describe", [], "serial");
  const serial = fakeSuite("describe", ["s1", "s2", "s3"].map(fakeTest), "serial");
  const fileDefault = fakeSuite("file", ["d1", "d2"].map(fakeTest), "default");
  const fileParallel = fakeSuite(
    "file",
    [fakeTest("p1"), emptySerial, serial, fakeTest("p2")],
    "parallel",
  );
  return fakeSuite(
    "root",
    [fakeSuite("project", [fileParallel, fileDefault], "default")],
    "default",
  );
}

function twoTestRoot() {
  return fakeSuite("root", [fakeSuite("project", [fakeSuite("file", ["a1", "a2"].map(fakeTest))])]);
}

test("deals parallel tests round-robin across shards with no duplicates or omissions", async () => {
  const shards = await Promise.all(
    [1, 2, 3].map((current) => runShard(parallelRoot, { current, total: 3 })),
  );

  expect(shards.every((shard) => shard.skippedBuiltIn)).toBe(true);
  expect(shards.map((shard) => shard.kept)).toEqual([
    ["a1", "a4", "b3"],
    ["a2", "b1"],
    ["a3", "b2"],
  ]);
  const combined = shards.flatMap((shard) => shard.kept);
  expect(combined.toSorted()).toEqual(
    parallelRoot()
      .allTests()
      .map((item) => item.id)
      .toSorted(),
  );
});

test("keeps serial and default suites intact as whole excluded units and ignores empty suites", async () => {
  const shard1 = await runShard(mixedRoot, { current: 1, total: 2 });
  const shard2 = await runShard(mixedRoot, { current: 2, total: 2 });

  expect(shard1.kept).toEqual(["p1", "p2"]);
  expect(shard2.kept).toEqual(["s1", "s2", "s3", "d1", "d2"]);
  expect(shard1.excluded.map((target) => target.type)).toEqual(["describe", "file"]);
  expect(shard2.excluded.map((target) => target.type)).toEqual(["test", "test"]);
});

test("leaves unsharded runs untouched", async () => {
  const unsharded = await runShard(twoTestRoot, null);
  const single = await runShard(twoTestRoot, { current: 1, total: 1 });

  expect(unsharded).toEqual({ skippedBuiltIn: false, excluded: [], kept: ["a1", "a2"] });
  expect(single).toEqual({ skippedBuiltIn: false, excluded: [], kept: ["a1", "a2"] });
});
