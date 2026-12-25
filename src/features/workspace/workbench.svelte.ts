import { Effect, Fiber } from "effect";
import {
  check,
  dropped,
  FileError,
  pick,
  recent,
  remove,
  type DocumentId,
  type FileReason,
} from "#features/documents";
import { unreadFact, type Fact } from "#features/files";
import { openSession, type Opening, type Session } from "./session.svelte.ts";
import { forget, remembered } from "./tab.ts";

type Theme = "light" | "dark";

/** What the user waits for before another file opens. A slow disk goes on in the background. */
const PATIENCE = "1 second";

/** The page: at most one open file, and what the user chose for all files. */
export class Workbench {
  session = $state.raw<Session>();
  /** The file that the browser could not read. */
  unread = $state.raw<Fact>();
  /** Whether the document from before a reload is on its way. */
  isRestoring = $state(true);
  proportional = $state(false);
  isDark = $state(false);

  /** The file that is on its way. Only the last one opens. */
  #opening: Fiber.Fiber<void> | undefined;

  /**
   * Closes the open file, whose edits stay in the list of files. If the browser cannot store them,
   * the user decides. Returns whether the page can go on.
   */
  readonly #leave = Effect.gen({ self: this }, function* () {
    const { session } = this;
    if (!session) return true;
    const isSafe =
      !session.view.edited ||
      session.view.access !== "write" ||
      (yield* Effect.isSuccess(Effect.timeout(session.flush, PATIENCE)));
    if (!isSafe && !globalThis.confirm("Discard edits?")) return false;
    const { id } = session.view;
    const closing = yield* Effect.forkDetach(
      Effect.andThen(session.close, session.isUnused ? Effect.ignore(remove(id)) : Effect.void),
      { startImmediately: true },
    );
    yield* Effect.ignore(Effect.timeout(Fiber.join(closing), PATIENCE));
    return true;
  });

  /** The page shows the closed file until the next one is ready. */
  readonly #replace = Effect.fnUntraced(
    { self: this },
    function* (opening: Opening) {
      if (!(yield* this.#leave)) return;
      this.session = yield* Effect.interruptible(openSession(opening)).pipe(
        Effect.onError(() => Effect.sync(() => (this.session = undefined))),
        Effect.tapError((error) =>
          this.#refuse(opening.name, error instanceof FileError ? error.reason : "failed"),
        ),
      );
      this.unread = undefined;
    },
    Effect.uninterruptible,
  );

  #refuse(name: string, reason: FileReason) {
    return Effect.sync(() => {
      const fact = unreadFact(name, reason);
      if (this.session) this.session.files.tell(fact);
      else this.unread = fact;
    });
  }

  #go<E>(next: Effect.Effect<void, E>) {
    const before = this.#opening;
    this.#opening = Effect.runFork(
      Effect.andThen(before ? Fiber.interrupt(before) : Effect.void, Effect.ignore(next)),
    );
  }

  #open<E>(reading: Effect.Effect<Opening, E>) {
    this.#go(Effect.flatMap(reading, this.#replace));
  }

  /** Goes on with the document that this tab had before a reload. */
  restore = () => {
    const tab = remembered();
    const mine = Effect.flatMap(recent, (all) =>
      Effect.fromNullishOr(all.find(({ id }) => id === tab?.id)),
    );
    const opening = Effect.map(mine, ({ id, name }) => ({
      name,
      source: id,
      recovers: tab?.hasLeft === false,
    }));
    const done = Effect.sync(() => (this.isRestoring = false));
    this.#go(Effect.ensuring(tab ? Effect.flatMap(opening, this.#replace) : Effect.void, done));
  };

  /** Goes back to the list of files. */
  close() {
    this.#go(
      Effect.map(this.#leave, (hasLeft) => {
        if (!hasLeft) return;
        this.session = undefined;
        forget();
      }).pipe(Effect.uninterruptible),
    );
  }

  open(id: DocumentId, name: string) {
    this.#open(Effect.succeed({ name, source: id }));
  }

  create() {
    const name = "new.rdl";
    this.#open(Effect.succeed({ name, source: { newFile: name } }));
  }

  /** Without a permission for the clipboard, the user can paste in the empty source. */
  paste(
    reading = Effect.orElseSucceed(
      Effect.tryPromise(() => navigator.clipboard.readText()),
      () => "",
    ),
  ) {
    const name = "untitled.rdl";
    this.#open(
      Effect.map(reading, (pasted) => ({
        name,
        source: { newFile: name },
        pasted,
        showSource: true,
      })),
    );
  }

  pick() {
    Effect.runFork(
      pick.pipe(
        Effect.map((source) => this.#read(source)),
        Effect.catchTags({
          Cancelled: () => Effect.void,
          FileError: ({ reason }) => this.#refuse("", reason),
        }),
      ),
    );
  }

  drop(items: DataTransferItemList) {
    Effect.runFork(Effect.map(dropped(items), (source) => source && this.#read(source)));
  }

  /** Reads the file first, because one that cannot open must not close another one. */
  #read(source: FileSystemFileHandle | File) {
    const { name } = source;
    const refuse = ({ reason }: FileError) => this.#refuse(name, reason);
    const readable = Effect.tapError(check(source), refuse);
    this.#open(Effect.as(readable, { name, source, recovers: true }));
  }

  /** A choice that equals the system follows it again. */
  toggleTheme() {
    const theme: Theme = this.isDark ? "light" : "dark";
    this.isDark = !this.isDark;
    const { dataset } = document.documentElement;
    if (matchMedia("(prefers-color-scheme: dark)").matches === this.isDark) delete dataset.theme;
    else dataset.theme = theme;
  }

  followSystem = () => {
    const system = matchMedia("(prefers-color-scheme: dark)");
    const follow = () => {
      if (!document.documentElement.dataset.theme) this.isDark = system.matches;
    };
    follow();
    system.addEventListener("change", follow);
    return () => system.removeEventListener("change", follow);
  };
}
