import type { FullConfig, Reporter, Suite, TestCase, TestRun } from "@playwright/test/reporter";

type ShardTest = Pick<TestCase, "type">;

interface ShardSuite<T extends ShardTest = ShardTest> extends Pick<Suite, "type"> {
  entries(): readonly (T | this)[];
  allTests(): readonly T[];
}

type ShardTarget<S extends ShardSuite> = S | ReturnType<S["allTests"]>[number];

interface ShardRun<S extends ShardSuite> extends Pick<TestRun, "skipSharding"> {
  mode(suite: S): ReturnType<TestRun["mode"]>;
  exclude(target: ShardTarget<S>): void;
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
    config: Pick<FullConfig, "shard">;
    suite: S;
    testRun: ShardRun<S>;
  }): Promise<void> {
    if (!config.shard || config.shard.total <= 1) return Promise.resolve();
    testRun.skipSharding();
    const { total } = config.shard;
    const keep = config.shard.current - 1;
    let index = 0;

    const deal = (target: ShardTarget<S>) => {
      if (index % total !== keep) testRun.exclude(target);
      index += 1;
    };

    const visit = (current: S): void => {
      if (
        current.type !== "root" &&
        current.type !== "project" &&
        testRun.mode(current) !== "parallel"
      ) {
        if (current.allTests().length > 0) deal(current);
        return;
      }
      // Playwright's TestRun.exclude detaches entries in place from suite.entries().
      for (const entry of current.entries().slice()) {
        if (entry.type === "test") deal(entry);
        else visit(entry);
      }
    };

    visit(suite);
    return Promise.resolve();
  }
}
