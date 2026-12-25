import { Effect } from "effect";
import { NoBase } from "../errors.ts";
import type { Commit, ObjectId } from "../protocol.ts";
import type { GitObject, Objects } from "./objects.ts";
import { findInTree, messageOf, parseCommit, parseTag, type TreeEntry } from "./parse.ts";

const MAX_LINKS = 10;

interface Peeled {
  readonly id: ObjectId;
  readonly content: Uint8Array;
}

export interface CommitNode extends Omit<ReturnType<typeof parseCommit>, "tree"> {
  readonly id: ObjectId;
  readonly tree: ObjectId;
  readonly described: Effect.Effect<Commit>;
}

/** Commits and trees as git shows them, with the replacements of `git replace`. */
export class Graph {
  readonly #objects: Objects;
  readonly #replacements: ReadonlyMap<ObjectId, ObjectId>;
  readonly #entries = new Map<string, TreeEntry | undefined>();

  constructor(objects: Objects, replacements: ReadonlyMap<ObjectId, ObjectId>) {
    this.#objects = objects;
    this.#replacements = replacements;
  }

  read(id: ObjectId) {
    let shown = id;
    for (let link = 0; link < MAX_LINKS; link += 1) shown = this.#replacements.get(shown) ?? shown;
    return this.#objects.read(shown);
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
      if (this.#entries.has(key)) return this.#entries.get(key);
      const entry = findInTree((yield* this.read(tree)).content, name);
      this.#entries.set(key, entry);
      return entry;
    },
  );

  readonly #peel = Effect.fnUntraced(
    { self: this },
    function* (this: Graph, named: ObjectId): Effect.fn.Return<Peeled | undefined, NoBase> {
      let id: ObjectId | undefined = named;
      for (let link = 0; id !== undefined && link < MAX_LINKS; link += 1) {
        const { type, content }: GitObject = yield* this.read(id);
        if (type === "commit") return { id, content };
        id = type === "tag" ? parseTag(content) : undefined;
      }
      return undefined;
    },
  );
}

const nodeOf = Effect.fnUntraced(function* ({ id, content }: Peeled) {
  const { tree, parents, seconds } = parseCommit(content);
  if (tree === undefined) return yield* new NoBase({ reason: "damaged" });
  const described = Effect.map(messageOf(content), (message) => ({
    id,
    message,
    time: seconds * 1000,
  }));
  return { id, tree, parents, seconds, described } satisfies CommitNode;
});
