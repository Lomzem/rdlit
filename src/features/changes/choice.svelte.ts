import { Effect, Fiber, Scope } from "effect";
import {
  chooseRepository,
  fromFile,
  fromPaste,
  HEAD,
  knownRepository,
  type Cancelled,
  type NoBase,
  type Reason,
  type Repository,
} from "#features/base";
import type { Base, Comparison, Issue, Reviewed } from "#features/compile";
import { Offers, type Many, type Named } from "./offers.svelte.ts";
import { KINDS, readOlder, type Kind, type Older } from "./older.ts";
import { factOf } from "./reasons.ts";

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
  /** Its name, and what is wrong. */
  readonly words: readonly string[];
  /** The text, if the page has it, and the place of its first error. */
  readonly older?: Older;
  readonly at?: number;
  /** Whether the browser asks again. */
  readonly canAllow: boolean;
}

/** What the page reads now, for the user. */
interface Reading {
  readonly name: string;
  readonly fiber: Fiber.Fiber<void> | undefined;
}

const DOT = "·";

function troubleIn(older: Older, { message, from }: Issue): Trouble {
  const lines = older.base.text.slice(0, from).split("\n");
  const place = `${lines.length}:${(lines.at(-1)?.length ?? 0) + 1}`;
  return { words: [older.name, DOT, place, message], older, at: from, canAllow: false };
}

function isSame(one: Older, other: Older) {
  return one.kind === other.kind && one.base.text === other.base.text;
}

/** The version that the screen compares with, and the way to another one. */
export class Choice {
  readonly #host: ChoiceHost;
  readonly offers = new Offers(() => this.#tell());
  /** Its comparison shows until the next one is there. */
  current = $state.raw<Older>();
  #wanted = $state.raw<Older>();
  /** What the user waits for. The page chooses the first version on its own, without a word. */
  reading = $state.raw<Reading>();
  trouble = $state.raw<Trouble>();
  repository = $state.raw<Repository>();
  /** Whether the browser keeps the folder from the page until the user allows it. */
  needsPermission = $state(false);
  #saved = $state.raw<Older>();
  #file: FileSystemFileHandle | undefined;
  #finding: Fiber.Fiber<void> | undefined;
  /** The user chose the version, so the page does not. */
  #isChosen = false;
  #isRefreshing = false;

  constructor(host: ChoiceHost) {
    this.#host = host;
  }

  /** The versions with a text: one of each kind, and of its kind the compared one. */
  readonly versions = $derived.by(() => {
    const all = [this.current, this.#saved, ...this.offers.read].filter(
      (older) => older !== undefined,
    );
    return KINDS.flatMap((kind) => all.find((older) => older.kind === kind) ?? []);
  });

  comparisonOf(older: Older | undefined): Comparison | undefined {
    return older && this.#host.reviewed().get(older.base)?.comparison;
  }

  /** The first error of a version that nothing can compare with. */
  issueOf(older: Older | undefined): string | undefined {
    const [issue] = (older && this.#host.reviewed().get(older.base)?.issues) ?? [];
    return issue && older && troubleIn(older, issue).words.slice(2).join(" ");
  }

  #run<A>(effect: Effect.Effect<A, never, Scope.Scope>) {
    const { scope } = this.#host;
    return Effect.runSync(effect.pipe(Scope.provide(scope), Effect.asVoid, Effect.forkIn(scope)));
  }

  /** Follows the file. Each save gives another text, and the first one can give it a folder. */
  follow() {
    const [text, file] = [this.#host.saved(), this.#host.file()];
    if (text !== undefined && text !== this.#saved?.base.text) this.#follow(text);
    if (!file || file === this.#file) return;
    this.#file = file;
    this.#run(this.#findRepository(file));
  }

  #follow(text: string) {
    const name = "Last save";
    this.#saved = { kind: "saved", name, detail: this.#host.name(), base: { name, text } };
    const compared = this.#wanted ?? this.current;
    if (!compared || compared.kind === "saved") this.#wanted = this.#saved;
    this.#tell();
  }

  /** Tells the compiler which texts the page needs. */
  #tell() {
    const listed = this.offers.read.length > 0 ? this.versions : [this.current];
    const all = [this.#wanted, ...listed].filter((older) => older !== undefined);
    this.#host.compareWith([...new Set(all.map(({ base }) => base))]);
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
    else this.#blame(wanted, issue);
    this.#tell();
  }

  /** The page keeps what it compares with, unless that now has another text. */
  #blame(wanted: Older, issue: Issue) {
    const isNewer = this.current?.kind === wanted.kind && this.current.name === wanted.name;
    if (!this.#isChosen && !isNewer && this.current) return;
    if (isNewer) this.current = undefined;
    this.trouble = troubleIn(wanted, issue);
  }

  readonly #canRead = Effect.fnUntraced({ self: this }, function* (repository: Repository) {
    this.needsPermission = (yield* repository.permission) !== "granted";
    return !this.needsPermission;
  });

  /** The folder of an earlier visit gives HEAD. Without it, the last save is good enough. */
  readonly #findRepository = Effect.fnUntraced(
    { self: this },
    function* (file: FileSystemFileHandle) {
      const repository = yield* knownRepository(file);
      if (!repository) return;
      this.repository = repository;
      if (!(yield* this.#canRead(repository))) return;
      const head = yield* readOlder(repository, "head", "HEAD", HEAD);
      if (!this.#isChosen) this.#want(head);
    },
    (found) => Effect.ignore(found),
  );

  /** Reads the compared version again if it is not what its name means now. */
  refresh() {
    const { current, repository } = this;
    if (!current?.committed || !repository || this.#isRefreshing) return;
    const { kind, name, committed } = current;
    this.#isRefreshing = true;
    this.#run(
      Effect.gen({ self: this }, function* () {
        if (yield* repository.isCurrent(committed)) return;
        const older = yield* readOlder(repository, kind, name, committed.version);
        if (this.current === current && !this.#wanted) this.#want(older);
      }).pipe(
        Effect.catchTag("NoBase", ({ reason }) => Effect.sync(() => this.#refuse(name, reason))),
        Effect.ensuring(Effect.sync(() => (this.#isRefreshing = false))),
      ),
    );
  }

  #want(older: Older) {
    const { current } = this;
    if (current && isSame(current, older)) {
      this.current = { ...older, base: current.base };
      this.reading = undefined;
    } else this.#wanted = older;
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
    if (isFolder) this.needsPermission = true;
    const folder = this.repository ? [DOT, `${this.repository.name}/`] : [];
    const fact = factOf(reason);
    this.trouble = {
      words: isFolder ? [fact, ...folder] : [name, DOT, fact],
      canAllow: reason === "permission-prompt" && this.repository !== undefined,
    };
  }

  /** Finds the versions for the list. */
  offer() {
    const { repository } = this;
    if (!repository || this.#finding) return;
    const { find } = this.offers;
    this.#finding = this.#run(
      Effect.flatMap(this.#canRead(repository), (can) => (can ? find(repository) : Effect.void)),
    );
  }

  /** The list is gone, and its comparisons with it. */
  endOffer() {
    if (this.#finding) Effect.runFork(Fiber.interrupt(this.#finding));
    this.#finding = undefined;
    this.offers.clear();
    this.#tell();
  }

  showMore() {
    this.#run(this.offers.showMore);
  }

  chooseNamed(kind: Many, { name, version }: Named) {
    const { repository } = this;
    if (repository) this.#readFor(name, readOlder(repository, kind, name, version));
  }

  /** Asks the browser again for the folder. Call it in a click. */
  allow() {
    const { repository } = this;
    if (!repository) return;
    this.#readFor(
      "HEAD",
      Effect.andThen(repository.allow, () => {
        this.needsPermission = false;
        return readOlder(repository, "head", "HEAD", HEAD);
      }),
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
    this.#chooseText("file", file.name, fromFile(file));
  }

  choosePaste(pasted: string) {
    this.#chooseText("paste", "Paste", fromPaste(pasted));
  }

  #chooseText(kind: Kind, name: string, reading: ReturnType<typeof fromFile>) {
    this.#readFor(
      name,
      Effect.map(reading, ({ text }) => ({ kind, name, detail: "", base: { name, text } })),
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
        this.needsPermission = false;
        return readOlder(repository, "head", "HEAD", HEAD);
      }),
    );
  }
}
