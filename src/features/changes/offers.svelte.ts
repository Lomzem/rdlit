import { Effect } from "effect";
import {
  HEAD,
  type Commit,
  type HistoryPart,
  type Repository,
  type Version,
  type Versions,
} from "#features/base";
import { readOlder, shortId, shortRef, type Kind, type Older } from "./older.ts";

/** The kinds with more versions than the list shows at first. */
export type Many = Extract<Kind, "branch" | "tag" | "commit">;

/** A version that the page did not read. */
export interface Named {
  readonly name: string;
  readonly detail: string;
  readonly version: Version;
}

const PAGE = 50;
const BY_NUMBER = new Intl.Collator("en", { numeric: true });

/** A branch that the user did not name: the main one, or else the first. */
function likelyBranch({ branch, branches, remoteBranches }: Versions) {
  const others = [...branches, ...remoteBranches].filter((name) => name !== branch);
  return others.find((name) => /\/(?:main|master)$/u.test(name)) ?? others[0];
}

/** The one with the highest number comes first. */
function sortedTags({ tags }: Versions) {
  return tags.toSorted((one, other) => BY_NUMBER.compare(other, one));
}

function namedRef(ref: string): Named {
  return { name: shortRef(ref), detail: "", version: { ref } };
}

function namedCommit({ id, message }: Commit): Named {
  const [title = ""] = message.split("\n", 1);
  return { name: shortId(id), detail: title, version: { commit: id } };
}

/** The versions of a repository that the user can compare with. */
export class Offers {
  readonly #onread: () => void;
  /** One of each kind, with its text. */
  read = $state.raw<readonly Older[]>([]);
  #refs = $state.raw<Readonly<Record<Many, readonly Named[]>>>({ branch: [], tag: [], commit: [] });
  #more = $state.raw<HistoryPart["more"]>();
  /** The kind with all its versions in view. */
  openKind = $state<Many>();
  #size = $state(PAGE);

  /** Calls the function for each version that the page can compare with. */
  constructor(onread: () => void) {
    this.#onread = onread;
  }

  isLong(kind: Kind): kind is Many {
    if (kind !== "branch" && kind !== "tag" && kind !== "commit") return false;
    return this.#refs[kind].length > 1 || (kind === "commit" && this.#more !== undefined);
  }

  toggle(kind: Many) {
    this.openKind = this.openKind === kind ? undefined : kind;
    this.#size = PAGE;
  }

  /** The versions of the open kind. */
  readonly names = $derived.by(() =>
    this.openKind ? this.#refs[this.openKind].slice(0, this.#size) : [],
  );
  readonly hasMore = $derived.by(() => {
    if (!this.openKind) return false;
    const isCommit = this.openKind === "commit";
    return this.#refs[this.openKind].length > this.#size || (isCommit && this.#more !== undefined);
  });

  /** Shows more versions of the open kind. */
  readonly showMore = Effect.gen({ self: this }, function* () {
    this.#size += PAGE;
    while (this.#more && this.#refs.commit.length < this.#size) yield* this.#addHistory(this.#more);
  }).pipe(Effect.ignore);

  /** Finds the versions, one after the other. */
  readonly find = Effect.fnUntraced(
    { self: this },
    function* (repository: Repository) {
      if ((yield* repository.permission) !== "granted") return;
      const versions = yield* repository.versions;
      const { branches, remoteBranches } = versions;
      const [branch, [tag]] = [likelyBranch(versions), sortedTags(versions)];
      yield* this.#add(repository, "head", "HEAD", HEAD);
      if (branch !== undefined) {
        yield* this.#add(repository, "branch", shortRef(branch), { ref: branch });
      }
      if (tag !== undefined) yield* this.#add(repository, "tag", shortRef(tag), { ref: tag });
      this.#refs = {
        branch: [...branches, ...remoteBranches].map(namedRef),
        tag: sortedTags(versions).map(namedRef),
        commit: [],
      };
      yield* this.#addHistory(repository.history(HEAD));
      while (this.#more && this.#refs.commit.length < 2) yield* this.#addHistory(this.#more);
      // The newest commit of the file has the text of HEAD.
      const [, before] = this.#refs.commit;
      if (before) yield* this.#add(repository, "commit", before.name, before.version);
    },
    (found) => Effect.ignore(found),
  );

  readonly #addHistory = Effect.fnUntraced(
    { self: this },
    function* (part: ReturnType<Repository["history"]>) {
      const { commits, more } = yield* part;
      this.#refs = { ...this.#refs, commit: [...this.#refs.commit, ...commits.map(namedCommit)] };
      this.#more = more;
    },
  );

  /** A version without a readable text is no reason to stop. */
  #add(repository: Repository, kind: Kind, name: string, version: Version) {
    return readOlder(repository, kind, name, version).pipe(
      Effect.map((older) => {
        this.read = [...this.read, older];
        this.#onread();
      }),
      Effect.ignore,
    );
  }

  clear() {
    this.read = [];
    this.#refs = { branch: [], tag: [], commit: [] };
    this.#more = undefined;
    this.openKind = undefined;
  }
}
