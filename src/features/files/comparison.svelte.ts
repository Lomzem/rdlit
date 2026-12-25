import { Effect, Fiber } from "effect";
import { askWorker } from "#lib/ask-worker.ts";
import { difference, type Change } from "#features/documents";
import { hunksOf, withEnding, type Hunk } from "./hunks.ts";
import type { Request } from "./worker.ts";

/** A document takes more changes than this faster as one. */
const MOST_CHANGES = 1000;

/** The two texts, and when another program wrote theirs. */
export interface Versions {
  readonly mine: string;
  readonly theirs: string;
  readonly time: Date | undefined;
}

function startWorker() {
  return new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
}

/** The page compares by itself if the Worker cannot start. */
function compare(request: Request) {
  return Effect.orElseSucceed(askWorker<readonly Hunk[]>(startWorker, request), () =>
    hunksOf(request.mine, request.theirs),
  );
}

/** The differences between the text and the version on disk, and what the user takes of it. */
export class Comparison {
  readonly versions: Versions;
  /** Nothing while the Worker compares. */
  hunks = $state.raw<readonly Hunk[]>();
  #taken = $state.raw<ReadonlySet<Hunk>>(new Set());
  readonly #comparing: Fiber.Fiber<void>;

  constructor(versions: Versions) {
    this.versions = versions;
    const { mine, theirs } = versions;
    this.#comparing = Effect.runFork(
      Effect.map(compare({ mine, theirs }), (hunks) => {
        this.hunks = hunks;
      }),
    );
  }

  stop() {
    Effect.runFork(Fiber.interrupt(this.#comparing));
  }

  isTaken(hunk: Hunk) {
    return this.#taken.has(hunk);
  }

  take(hunk: Hunk, isTaken: boolean) {
    const taken = new Set(this.#taken);
    if (isTaken) taken.add(hunk);
    else taken.delete(hunk);
    this.#taken = taken;
  }

  /** The last change in the text comes first, so its offsets hold after each earlier one. */
  get changes(): readonly Change[] {
    const taken = (this.hunks ?? []).filter((hunk) => this.isTaken(hunk));
    const endings = taken.find(({ isEndings }) => isEndings);
    const places = taken.filter((hunk) => hunk !== endings);
    if (!endings && places.length <= MOST_CHANGES)
      return places.map(({ from, to, theirs }) => ({ from, to, insert: theirs })).toReversed();
    const { mine } = this.versions;
    const parts: string[] = [];
    let end = 0;
    for (const { from, to, theirs } of places) {
      parts.push(mine.slice(end, from), theirs);
      end = to;
    }
    const next = [...parts, mine.slice(end)].join("");
    return difference(mine, endings ? withEnding(next, endings.theirs) : next);
  }
}
