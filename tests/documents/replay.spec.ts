import { expect, test, type Page } from "@playwright/test";
import { Schema } from "effect";
import {
  diskStep,
  DiskState,
  flushStep,
  FlushState,
  journalStep,
  JournalState,
  movesOf,
} from "./moves.ts";
import { tracesOf } from "./traces.ts";

const SHARDS = [1, 2, 3, 4];

const MODELS = [
  {
    model: "Journal",
    actions: 20,
    options: { count: 25, depth: 45 },
    prepare: (trace: readonly unknown[]) => {
      const states = Schema.decodeUnknownSync(Schema.Array(JournalState))(trace.slice(1));
      const steps = states.map(journalStep);
      const moves = movesOf(steps);
      return {
        steps,
        replay: (page: Page) => page.evaluate((all) => rdlit.replayJournal(all), moves),
      };
    },
  },
  {
    model: "Disk",
    actions: 18,
    options: { count: 50, depth: 30 },
    prepare: (trace: readonly unknown[]) => {
      const states = Schema.decodeUnknownSync(Schema.Array(DiskState))(trace.slice(1));
      const steps = states.map(diskStep);
      const moves = movesOf(steps);
      return {
        steps,
        replay: (page: Page) => page.evaluate((all) => rdlit.replayDisk(all), moves),
      };
    },
  },
  {
    model: "Flush",
    actions: 39,
    options: { count: 60, depth: 45 },
    prepare: (trace: readonly unknown[]) => {
      const states = Schema.decodeUnknownSync(Schema.Array(FlushState))(trace);
      const steps = states.map(flushStep);
      const moves = movesOf(steps);
      return {
        steps,
        replay: (page: Page) => page.evaluate((all) => rdlit.replayFlush(all), moves),
      };
    },
  },
];

for (const { model, options, actions, prepare } of MODELS) {
  for (const shard of SHARDS) {
    test(`the module follows the ${model} model, part ${shard}`, async ({ page }) => {
      test.setTimeout(60_000);
      const traces = await tracesOf(model, { seed: shard, ...options });
      await page.goto("/");
      const taken = new Set<string>();
      for (const [index, trace] of traces.entries()) {
        const { steps, replay } = prepare(trace);
        for (const { action } of steps) taken.add(action);
        const failure = await replay(page).catch((error: unknown) => String(error));
        const told = steps.map(({ action }) => action).join(" ");
        expect(failure, `trace ${index}: ${told}`).toBeUndefined();
      }
      expect(taken.size).toBeGreaterThanOrEqual(actions);
    });
  }
}
