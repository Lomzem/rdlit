import { Effect } from "effect";
import { NoBase } from "../errors.ts";
import type { Commit, ObjectId } from "../protocol.ts";
import type { GitObject } from "./inflate.ts";
import type { Objects } from "./objects.ts";
import { findInTree, messageOf, parseCommit, parseTag, type TreeEntry } from "./parse.ts";

/** Git gives up at the fifth link of a chain. */
const MAX_REPLACEMENTS = 4;
const MAX_TAGS = 64;

const damaged = Effect.fail(new NoBase({ reason: "damaged" }));
const unsettled = Effect.fail(new NoBase({ reason: "included-settings" }));

interface Peeled {
  readonly id: ObjectId;
  readonly content: Uint8Array;
}

export interface CommitNode extends NonNullable<ReturnType<typeof parseCommit>> {
  readonly id: ObjectId;
  readonly described: Effect.Effect<Commit>;
}

export interface Replacements {
  readonly byId: ReadonlyMap<ObjectId, ObjectId>;
  /** Whether git uses them. Undefined if nothing here tells. */
  readonly used: boolean | undefined;
}

export type Entries = Map<string, TreeEntry | undefined>;

/** Commits and trees as git shows them, with the replacements of `git replace`. */
export class Graph {
  readonly #objects: Objects;
  readonly #replacements: Replacements;
  readonly #entries: Entries;
  /** Whether a replacement changed something that was read here. */
  replaced = false;

  constructor(objects: Objects, replacements: Replacements, entries: Entries) {
    this.#objects = objects;
    this.#replacements = replacements;
    this.#entries = entries;
  }

  read(id: ObjectId): Effect.Effect<GitObject, NoBase> {
    let shown = id;
    for (let link = 0; link <= MAX_REPLACEMENTS; link += 1) {
      const next = this.#replacements.byId.get(shown);
      if (next === undefined) return this.#objects.read(shown);
      if (this.#replacements.used === undefined) return unsettled;
      this.replaced = true;
      shown = next;
    }
    return damaged;
  }

  /** The commit that an object names, or undefined for a tree or a blob. */
  readonly commitOf = Effect.fnUntraced({ self: this }, function* (this: Graph, named: ObjectId) {
    const found = yield* this.#peel(named);
    return found && (yield* nodeOf(found));
  });

  readonly entryAt = Effect.fnUntraced(
    { self: this },
    function* (this: Graph, tree: ObjectId, path: readonly string[]) {
      let entry: TreeEntry | undefined = { kind: "directory", id: tree, identity: tree };
      for (const name of path) {
        if (entry?.kind !== "directory") return undefined;
        entry = yield* this.#childOf(entry.id, name);
      }
      return entry;
    },
  );

  readonly #childOf = Effect.fnUntraced(
    { self: this },
    function* (this: Graph, tree: ObjectId, name: string) {
      const key = `${tree} ${name}`;
      this.replaced ||= this.#replacements.byId.has(tree);
      if (this.#entries.has(key)) return this.#entries.get(key);
      const { type, content } = yield* this.read(tree);
      const found = type === "tree" ? findInTree(content, name) : undefined;
      if (!found) return yield* damaged;
      const { entry } = found;
      this.#entries.set(key, entry);
      return entry;
    },
  );

  readonly #peel = Effect.fnUntraced(
    { self: this },
    function* (this: Graph, named: ObjectId): Effect.fn.Return<Peeled | undefined, NoBase> {
      let id = named;
      for (let link = 0; link <= MAX_TAGS; link += 1) {
        const { type, content }: GitObject = yield* this.read(id);
        if (type === "commit") return { id, content };
        if (type !== "tag") return undefined;
        id = parseTag(content) ?? (yield* damaged);
      }
      return yield* damaged;
    },
  );
}

const nodeOf = Effect.fnUntraced(function* ({ id, content }: Peeled) {
  const { tree, parents, seconds } = parseCommit(content) ?? (yield* damaged);
  const described = Effect.map(messageOf(content), (message) => ({
    id,
    message,
    time: seconds * 1000,
  }));
  return { id, tree, parents, seconds, described } satisfies CommitNode;
});
