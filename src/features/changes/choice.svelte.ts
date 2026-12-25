import { Effect, Fiber, Scope } from "effect";
import {
  chooseRepository,
  fromFile,
  fromPaste,
  HEAD,
  knownRepository,
  type Cancelled,
  type CommittedBase,
  type NoBase,
  type Reason,
  type Repository,
  type Version,
  type Versions,
} from "#features/base";
import type { Base, Comparison, Issue, Reviewed } from "#features/compile";
import { factOf } from "./reasons.ts";

/** An older text that the user can compare with. */
export interface Older {
  readonly kind: "saved" | "head" | "branch" | "tag" | "commit" | "file" | "paste";
  /** `HEAD`, `release/1.8`, or the start of a commit. */
  readonly name: string;
  /** The commit, or the name of the file. */
  readonly detail: string;
  readonly base: Base;
  /** For a version of the repository. */
  readonly committed?: CommittedBase;
}

export interface ChoiceHost {
  readonly name: () => string;
  /** The text of the last save. */
  readonly saved: () => string | undefined;
  readonly file: () => FileSystemFileHandle | undefined;
  readonly compareWith: (bases: readonly Base[]) => void;
  readonly reviewed: () => ReadonlyMap<Base, Reviewed>;
  readonly scope: Scope.Scope;
}

/** Why the page cannot compare with a version. */
export interface Trouble {
  readonly name: string;
  readonly fact: string;
  /** The text, if the page has it, and the place of its first error. */
  readonly older?: Older;
  /** Where its first error is, such as `83:61`. */
  readonly place?: string;
  /** The place in the text. */
  readonly at?: number;
  /** Whether the browser asks again. */
  readonly canAllow: boolean;
}

/** What the page reads now, for the user. */
interface Reading {
  readonly name: string;
  readonly fiber: Fiber.Fiber<void> | undefined;
}

/** The first digits, as Git shows them. */
const SHORT = 7;

function olderOf(kind: Older["kind"], name: string, committed: CommittedBase): Older {
  const { commit, conversions } = committed;
  const detail = [commit.id.slice(0, SHORT), ...conversions].join(" · ");
  return { kind, name, detail, base: { name, text: committed.text }, committed };
}

function troubleIn(older: Older, { message, from }: Issue): Trouble {
  const lines = older.base.text.slice(0, from).split("\n");
  return {
    name: older.name,
    fact: message,
    older,
    place: `${lines.length}:${(lines.at(-1)?.length ?? 0) + 1}`,
    at: from,
    canAllow: false,
  };
}

/** A branch that the user did not name: the main one, or else the first. */
function likelyBranch({ branch, branches, remoteBranches }: Versions) {
  const others = [...branches, ...remoteBranches].filter((name) => name !== branch);
  return others.find((name) => /\/(?:main|master)$/u.test(name)) ?? others[0];
}

const BY_NUMBER = new Intl.Collator("en", { numeric: true });

/** The tag with the highest number. */
function lastTag({ tags }: Versions) {
  return tags.toSorted((one, other) => BY_NUMBER.compare(one, other)).at(-1);
}

/** `release/1.8` for `refs/heads/release/1.8`. */
export function shortRef(ref: string) {
  return ref.replace(/^refs\/(?:heads|remotes|tags)\//u, "");
}

/** The version that the screen compares with, and the way to another one. */
export class Choice {
  readonly #host: ChoiceHost;
  /** Its comparison shows until the next one is there. */
  current = $state.raw<Older>();
  #wanted = $state.raw<Older>();
  /** What the user waits for. The page chooses the first version on its own, without a word. */
  reading = $state.raw<Reading>();
  trouble = $state.raw<Trouble>();
  repository = $state.raw<Repository>();
  /** The versions that the list offers, once it has them. */
  offered = $state.raw<readonly Older[]>([]);
  #saved = $state.raw<Older>();
  /** The user chose the version, so the page does not. */
  #isChosen = false;

  constructor(host: ChoiceHost) {
    this.#host = host;
  }

  /** Chooses the first version to compare with. */
  start() {
    this.follow();
    this.#run(this.#findRepository);
  }

  /** The last save, or nothing for a text without a file. */
  get saved() {
    return this.#saved;
  }

  comparisonOf(older: Older | undefined): Comparison | undefined {
    return older && this.#host.reviewed().get(older.base)?.comparison;
  }

  #run<A>(effect: Effect.Effect<A, never, Scope.Scope>) {
    const { scope } = this.#host;
    return Effect.runSync(effect.pipe(Scope.provide(scope), Effect.asVoid, Effect.forkIn(scope)));
  }

  /** Follows the file: each save gives another text to compare with. */
  follow() {
    const text = this.#host.saved();
    if (text === undefined || text === this.#saved?.base.text) return;
    const name = "Last save";
    const saved: Older = { kind: "saved", name, detail: this.#host.name(), base: { name, text } };
    const isCurrent = (this.#wanted ?? this.current)?.kind === "saved";
    this.#saved = saved;
    if (isCurrent || (!this.current && !this.#wanted)) this.#wanted = saved;
    this.#tell();
  }

  /** Tells the compiler which texts the page needs. */
  #tell() {
    const all = [this.current, this.#wanted, ...this.offered].filter(
      (older) => older !== undefined,
    );
    this.#host.compareWith(all.map(({ base }) => base));
    this.update();
  }

  /** Takes the wanted version once the compiler compared it. */
  update() {
    const wanted = this.#wanted;
    const reviewed = wanted && this.#host.reviewed().get(wanted.base);
    if (!wanted || !reviewed) return;
    const [issue] = reviewed.issues;
    if (!issue && !reviewed.comparison) return;
    this.#wanted = undefined;
    this.reading = undefined;
    if (!issue) this.current = wanted;
    else if (this.#isChosen || !this.current) {
      this.trouble = troubleIn(wanted, issue);
    }
    this.#tell();
  }

  /** The folder of an earlier visit gives HEAD. Without it, the last save is good enough. */
  readonly #findRepository = Effect.gen({ self: this }, function* () {
    const file = this.#host.file();
    const repository = file && (yield* knownRepository(file));
    if (!repository) return;
    this.repository = repository;
    if ((yield* repository.permission) !== "granted") return;
    const head = yield* this.#read(repository, "head", "HEAD", HEAD);
    if (!this.#isChosen) this.#want(head);
  }).pipe(Effect.ignore);

  #read(repository: Repository, kind: Older["kind"], name: string, version: Version) {
    return Effect.map(repository.read(version), (committed) => olderOf(kind, name, committed));
  }

  #want(older: Older) {
    this.#wanted = older;
    this.#tell();
  }

  /** Reads a version for the user, who can go on with the shown comparison meanwhile. */
  #readFor(name: string, reading: Effect.Effect<Older, NoBase | Cancelled, Scope.Scope>) {
    this.cancel();
    this.#isChosen = true;
    this.trouble = undefined;
    this.reading = { name, fiber: undefined };
    const fiber = this.#run(
      reading.pipe(
        Effect.map((older) => this.#want(older)),
        Effect.catchTag("Cancelled", () => Effect.sync(() => (this.reading = undefined))),
        Effect.catchTag("NoBase", ({ reason }) => Effect.sync(() => this.#refuse(name, reason))),
      ),
    );
    if (this.reading) this.reading = { name, fiber };
  }

  #refuse(name: string, reason: Reason) {
    this.reading = undefined;
    const isFolder = reason.startsWith("permission");
    this.trouble = {
      name: isFolder ? (this.repository?.name ?? name) : name,
      fact: factOf(reason),
      canAllow: reason === "permission-prompt",
    };
  }

  /** Finds the versions for the list, one after the other. */
  offer() {
    const { repository } = this;
    if (repository) this.#run(Effect.ignore(this.#offerFrom(repository)));
  }

  #add(older: Older) {
    if (this.offered.some(({ kind, detail }) => kind === older.kind && detail === older.detail))
      return;
    this.offered = [...this.offered, older];
    this.#tell();
  }

  /** The list is gone, and its comparisons with it. */
  endOffer() {
    this.offered = [];
    this.#tell();
  }

  readonly #offerFrom = Effect.fnUntraced({ self: this }, function* (repository: Repository) {
    if ((yield* repository.permission) !== "granted") return;
    const versions = yield* repository.versions;
    const add = (kind: Older["kind"], name: string, version: Version) =>
      this.#read(repository, kind, name, version).pipe(
        Effect.map((older) => this.#add(older)),
        Effect.ignore,
      );
    yield* add("head", "HEAD", HEAD);
    const [branch, tag] = [likelyBranch(versions), lastTag(versions)];
    if (branch !== undefined) yield* add("branch", shortRef(branch), { ref: branch });
    if (tag !== undefined) yield* add("tag", shortRef(tag), { ref: tag });
    // The newest commit of the file has the text of HEAD.
    const [, before] = (yield* repository.history(HEAD)).commits;
    if (before) yield* add("commit", before.id.slice(0, SHORT), { commit: before.id });
  });

  /** Asks the browser again for the folder. Call it in a click. */
  allow() {
    const { repository } = this;
    if (!repository) return;
    this.#readFor(
      "HEAD",
      Effect.andThen(repository.allow, this.#read(repository, "head", "HEAD", HEAD)),
    );
  }

  /** Leaves the shown comparison as it is. */
  cancel() {
    const fiber = this.reading?.fiber;
    if (fiber) Effect.runFork(Fiber.interrupt(fiber));
    this.reading = undefined;
    this.#wanted = undefined;
    this.#tell();
  }

  choose(older: Older) {
    this.#readFor(older.name, Effect.succeed(older));
  }

  chooseFile(file: File) {
    this.#readFor(
      file.name,
      Effect.map(fromFile(file), ({ text }) => ({
        kind: "file",
        name: file.name,
        detail: "",
        base: { name: file.name, text },
      })),
    );
  }

  choosePaste(pasted: string) {
    const name = "Paste";
    this.#readFor(
      name,
      Effect.map(fromPaste(pasted), ({ text }) => ({
        kind: "paste",
        name,
        detail: "",
        base: { name, text },
      })),
    );
  }

  /** Asks for the folder of the repository, and compares with its HEAD. Call it in a click. */
  openRepository() {
    const file = this.#host.file();
    if (!file) return;
    this.#readFor(
      "HEAD",
      Effect.flatMap(chooseRepository(file), (repository) => {
        this.repository = repository;
        return this.#read(repository, "head", "HEAD", HEAD);
      }),
    );
  }
}
