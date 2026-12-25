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
/** How many branches or tags the page reads to find one that has the file. */
const MOST_READS = 20;
const BY_NUMBER = new Intl.Collator("en", { numeric: true });

/** The branches beside the one of HEAD. The main one comes first. */
function likelyBranches({ branch, branches, remoteBranches }: Versions) {
  const others = [...branches, ...remoteBranches].filter((name) => name !== branch);
  const main = others.find((name) => /\/(?:main|master)$/u.test(name));
  return main === undefined ? others : [main, ...others.filter((name) => name !== main)];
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

  /** The kinds that the repository has, although the page can have no text of them. */
  #kinds = $state.raw<readonly Many[]>([]);

  /** Calls the function for each version that the page can compare with. */
  constructor(onread: () => void) {
    this.#onread = onread;
  }

  get kinds() {
    return this.#kinds;
  }

  isLong(kind: Kind): kind is Many {
    if (kind !== "branch" && kind !== "tag" && kind !== "commit") return false;
    const isRead = this.read.some((older) => older.kind === kind);
    return (
      this.#refs[kind].length > (isRead ? 1 : 0) || (kind === "commit" && this.#more !== undefined)
    );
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
      const [branches, tags] = [likelyBranches(versions), sortedTags(versions)];
      yield* this.#add(repository, "head", "HEAD", HEAD);
      this.#refs = {
        branch: [...versions.branches, ...versions.remoteBranches].map(namedRef),
        tag: tags.map(namedRef),
        commit: [],
      };
      this.#kinds = [
        ...(branches.length > 0 ? (["branch"] as const) : []),
        ...(tags.length > 0 ? (["tag"] as const) : []),
      ];
      yield* this.#addFirst(repository, "branch", branches);
      yield* this.#addFirst(repository, "tag", tags);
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

  /** The first one that has the file. */
  readonly #addFirst = Effect.fnUntraced(
    { self: this },
    function* (repository: Repository, kind: Many, refs: readonly string[]) {
      for (const ref of refs.slice(0, MOST_READS)) {
        if (yield* this.#add(repository, kind, shortRef(ref), { ref })) return;
      }
    },
  );

  /** A version without a readable text is no reason to stop. Tells whether it has one. */
  #add(repository: Repository, kind: Kind, name: string, version: Version) {
    return readOlder(repository, kind, name, version).pipe(
      Effect.map((older) => {
        this.read = [...this.read, older];
        this.#onread();
        return true;
      }),
      Effect.orElseSucceed(() => false),
    );
  }

  clear() {
    this.read = [];
    this.#refs = { branch: [], tag: [], commit: [] };
    this.#more = undefined;
    this.#kinds = [];
    this.openKind = undefined;
  }
}
