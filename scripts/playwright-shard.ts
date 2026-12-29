import type { Reporter } from "@playwright/test/reporter";

type SuiteMode = "serial" | "parallel" | "default";

interface ShardConfig {
  readonly shard: { readonly current: number; readonly total: number } | null;
}

interface ShardTest {
  readonly type: "test";
}

interface ShardSuite<T extends ShardTest = ShardTest> {
  readonly type: "root" | "project" | "file" | "describe";
  entries(): readonly (T | this)[];
  allTests(): readonly T[];
}

type TestOf<S extends ShardSuite> = ReturnType<S["allTests"]>[number];

interface ShardRun<S extends ShardSuite> {
  mode(suite: S): SuiteMode;
  skipSharding(): void;
  exclude(test: TestOf<S>): void;
}

function collectUnits<S extends ShardSuite>(
  suite: S,
  modeOf: (suite: S) => SuiteMode,
  units: (readonly TestOf<S>[])[],
): void {
  if (suite.type !== "root" && suite.type !== "project" && modeOf(suite) !== "parallel") {
    const tests = suite.allTests();
    if (tests.length > 0) units.push(tests);
    return;
  }
  for (const entry of suite.entries()) {
    if (entry.type === "test") units.push([entry]);
    else collectUnits(entry, modeOf, units);
  }
}

/**
 * Deals execution units across Playwright shards round-robin instead of contiguous
 * alphabetical slices, so clusters of slow specs (such as source.spec.ts) never
 * pile onto one shard.
 */
export default class InterleavedShard implements Reporter {
  printsToStdio() {
    return false;
  }

  preprocess<S extends ShardSuite>({
    config,
    suite,
    testRun,
  }: {
    config: ShardConfig;
    suite: S;
    testRun: ShardRun<S>;
  }): Promise<void> {
    if (!config.shard || config.shard.total <= 1) return Promise.resolve();
    testRun.skipSharding();
    const units: (readonly TestOf<S>[])[] = [];
    collectUnits(suite, (current) => testRun.mode(current), units);
    const keep = config.shard.current - 1;
    for (const [index, unit] of units.entries()) {
      if (index % config.shard.total !== keep) {
        for (const test of unit) testRun.exclude(test);
      }
    }
    return Promise.resolve();
  }
}
