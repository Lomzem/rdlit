import { Effect, Result, Semaphore } from "effect";
import { NoBase } from "../errors.ts";
import type { Commit, ObjectId } from "../protocol.ts";
import type { CommitNode, Graph } from "./graph.ts";

const PART = 20;
const PART_MS = 200;

/**
 * The commits that `git log -- path` shows, newest first, without those that delete the file.
 * https://git-scm.com/docs/git-log#_history_simplification
 */
export class History {
  readonly key: string;
  readonly #graph: Graph;
  readonly #path: readonly string[];
  readonly #shallow: ReadonlySet<string>;
  readonly #found: Commit[] = [];
  readonly #seen: Set<ObjectId>;
  /** By time, the newest last. Of two with the same time, the first one found is last. */
  readonly #queue: CommitNode[];
  /** Two requests for the same history must not take the same commit twice. */
  readonly #oneAtATime = Semaphore.makeUnsafe(1);

  constructor(
    start: CommitNode,
    options: {
      key: string;
      graph: Graph;
      path: readonly string[];
      shallow: ReadonlySet<string>;
    },
  ) {
    this.key = options.key;
    this.#graph = options.graph;
    this.#path = options.path;
    this.#shallow = options.shallow;
    this.#queue = [start];
    this.#seen = new Set([start.id]);
  }

  /** Stops after 20 commits or 200 ms, so a part can have fewer commits, or none. */
  readonly partAfter = Effect.fnUntraced(
    { self: this },
    function* (this: History, skip: number) {
      const until = performance.now() + PART_MS;
      while (this.#queue.length > 0 && this.#found.length < skip + PART) {
        const step = yield* Effect.result(this.#step);
        if (Result.isFailure(step)) {
          if (this.#found.length <= skip) return yield* step.failure;
          break;
        }
        if (performance.now() > until) break;
      }
      return {
        key: this.key,
        commits: this.#found.slice(skip, skip + PART),
        ended: this.#queue.length === 0 && this.#found.length <= skip + PART,
      };
    },
    (part) => this.#oneAtATime.withPermit(part),
  );

  /** Changes this object only after all reads, so a failed step can run again. */
  get #step(): Effect.Effect<void, NoBase> {
    return Effect.gen({ self: this }, function* () {
      const commit = this.#queue.at(-1);
      if (!commit) return undefined;
      const entry = yield* this.#graph.entryAt(commit.tree, this.#path);
      const parents: CommitNode[] = [];
      let changed = true;
      for (const id of this.#shallow.has(commit.id) ? [] : commit.parents) {
        const parent = yield* this.#graph.commitOf(id);
        if (!parent) return yield* new NoBase({ reason: "damaged" });
        const before = yield* this.#graph.entryAt(parent.tree, this.#path);
        if (before?.identity === entry?.identity) {
          changed = false;
          parents.splice(0, parents.length, parent);
          break;
        }
        parents.push(parent);
      }
      const found = changed && entry?.kind === "file" ? yield* commit.described : undefined;
      this.#queue.pop();
      if (found) this.#found.push(found);
      for (const parent of parents) this.#add(parent);
      return undefined;
    });
  }

  #add(commit: CommitNode) {
    if (this.#seen.has(commit.id)) return;
    this.#seen.add(commit.id);
    const later = this.#queue.findIndex(({ seconds }) => seconds >= commit.seconds);
    this.#queue.splice(later === -1 ? this.#queue.length : later, 0, commit);
  }
}
